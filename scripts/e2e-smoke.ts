import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { io, type Socket } from 'socket.io-client';

interface CliOptions {
  baseUrl: string;
  timeoutMs: number;
  cleanup: boolean;
  verbose: boolean;
  delayMs: number;
}

interface SessionTokens {
  userId: string;
  accessToken: string;
  accessTokenExpiresIn: number;
  refreshToken: string;
  refreshTokenExpiresAt: string;
}

interface UserProfile {
  id: string;
  displayName: string | null;
  createdAt: string;
  lastSeenAt: string;
}

interface ListDto {
  id: string;
  name: string;
  isStarred: boolean;
  position: number;
  createdAt: string;
  updatedAt: string;
}

interface ListItemDto {
  id: string;
  title: string;
  isCompleted: boolean;
  position: number;
  createdAt: string;
  updatedAt: string;
}

interface ListMemberDto {
  userId: string;
  role: 'owner' | 'admin' | 'member';
  displayName: string;
  email: string | null;
  joinedAt: string;
}

interface ListSnapshotDto {
  list: ListDto;
  items: ListItemDto[];
  members: ListMemberDto[];
  serverTime: string;
}

interface SyncListResponse {
  applied: boolean;
  created: boolean;
  list: ListDto;
}

interface UpsertItemResponse {
  applied: boolean;
  item: ListItemDto;
}

interface DeleteItemResponse {
  applied: boolean;
}

interface CreateInviteResponse {
  inviteId: string;
  token: string;
  inviteCode: string;
  inviteUrl: string;
  expiresAt: string;
}

interface InviteValidationResponse {
  valid: boolean;
  errorCode?: string;
  message?: string;
  listName?: string;
  memberCount?: number;
  maxMembers: number;
  expiresAt?: string;
}

interface JoinListResponse extends ListSnapshotDto {
  alreadyMember: boolean;
}

interface RealtimeSubscriptionAck {
  ok: boolean;
  listId: string;
  errorCode?: string;
}

interface ListChangedBroadcastPayload {
  listId: string;
  entity: 'list' | 'item' | 'member';
  entityId: string;
  action: 'upserted' | 'deleted';
  occurredAt: string;
  data?: Record<string, unknown>;
}

function parseArgs(argv: string[]): CliOptions {
  let baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
  let timeoutMs = Number(process.env.SMOKE_TIMEOUT_MS ?? 5000);
  let cleanup = process.env.SMOKE_NO_CLEANUP !== 'true';
  let verbose = process.env.SMOKE_VERBOSE === 'true';
  let delayMs = Number(process.env.SMOKE_DELAY_MS ?? 0);

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--url' && argv[i + 1]) {
      baseUrl = argv[++i];
    } else if (arg.startsWith('--url=')) {
      baseUrl = arg.slice('--url='.length);
    } else if (arg === '--timeout-ms' && argv[i + 1]) {
      timeoutMs = Number(argv[++i]);
    } else if (arg.startsWith('--timeout-ms=')) {
      timeoutMs = Number(arg.slice('--timeout-ms='.length));
    } else if (arg === '--delay-ms' && argv[i + 1]) {
      delayMs = Number(argv[++i]);
    } else if (arg.startsWith('--delay-ms=')) {
      delayMs = Number(arg.slice('--delay-ms='.length));
    } else if (arg === '--no-cleanup') {
      cleanup = false;
    } else if (arg === '--verbose' || arg === '-v') {
      verbose = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(`Usage: pnpm run test:smoke -- [options]

Options:
  --url <url>          Target API base URL (default: $BASE_URL or http://localhost:3000)
  --timeout-ms <ms>    HTTP & WebSocket timeout in ms (default: 5000)
  --delay-ms <ms>      Optional delay between HTTP calls in ms (default: 0)
  --no-cleanup         Keep created test lists instead of deleting them on exit
  --verbose, -v        Print HTTP and WebSocket payloads
  --help, -h           Show this help message`);
      process.exit(0);
    }
  }

  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 5000,
    cleanup,
    verbose,
    delayMs: Number.isFinite(delayMs) && delayMs >= 0 ? delayMs : 0,
  };
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const activeSockets: Socket[] = [];
  let createdListId: string | null = null;
  let ownerAccessToken: string | null = null;
  let listDeleted = false;
  let passedSteps = 0;

  const logVerbose = (label: string, payload: unknown): void => {
    if (!options.verbose) return;
    console.log(`    [verbose] ${label}:`, JSON.stringify(payload, null, 2));
  };

  async function httpRequest<T = unknown>(
    method: string,
    path: string,
    opts: {
      token?: string;
      body?: unknown;
      headers?: Record<string, string>;
      expectedStatus: number;
      parseAs?: 'json' | 'text' | 'none';
    },
  ): Promise<T> {
    if (options.delayMs > 0) {
      await sleep(options.delayMs);
    }

    const url = `${options.baseUrl}${path}`;
    const headers: Record<string, string> = { ...opts.headers };
    if (opts.token) {
      headers.Authorization = `Bearer ${opts.token}`;
    }
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);

    try {
      const response = await fetch(url, {
        method,
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: controller.signal,
      });

      const parseAs =
        opts.parseAs ?? (response.status === 204 ? 'none' : 'json');
      const rawText = parseAs === 'none' ? '' : await response.text();

      if (response.status !== opts.expectedStatus) {
        throw new Error(
          `${method} ${path} expected HTTP ${opts.expectedStatus}, got ${response.status}: ${rawText}`,
        );
      }

      if (parseAs === 'none') {
        return undefined as T;
      }

      if (parseAs === 'text') {
        logVerbose(
          `${method} ${path} (${response.status})`,
          rawText.slice(0, 200),
        );
        return rawText as T;
      }

      const parsed = rawText ? (JSON.parse(rawText) as T) : (undefined as T);
      logVerbose(`${method} ${path} (${response.status})`, parsed);
      return parsed;
    } finally {
      clearTimeout(timer);
    }
  }

  function connectRealtime(token?: string): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const socket = io(`${options.baseUrl}/realtime`, {
        auth: token ? { token } : undefined,
        transports: ['websocket'],
        reconnection: false,
        timeout: options.timeoutMs,
      });
      activeSockets.push(socket);

      const timer = setTimeout(() => {
        socket.disconnect();
        reject(
          new Error(
            `Timed out connecting to /realtime after ${options.timeoutMs}ms`,
          ),
        );
      }, options.timeoutMs);

      socket.once('connect', () => {
        clearTimeout(timer);
        resolve(socket);
      });
      socket.once('connect_error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  function emitWithAck<T>(
    socket: Socket,
    event: string,
    payload: unknown,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for ack on "${event}"`));
      }, options.timeoutMs);

      socket.emit(event, payload, (ack: T) => {
        clearTimeout(timer);
        logVerbose(`ws ack ${event}`, ack);
        resolve(ack);
      });
    });
  }

  function waitForEvent<T>(
    socket: Socket,
    event: string,
    predicate?: (data: T) => boolean,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      const onEvent = (data: T) => {
        logVerbose(`ws recv ${event}`, data);
        if (predicate && !predicate(data)) {
          return;
        }
        clearTimeout(timer);
        socket.off(event, onEvent);
        resolve(data);
      };
      const timer = setTimeout(() => {
        socket.off(event, onEvent);
        reject(
          new Error(
            `Timed out waiting for WS event "${event}" after ${options.timeoutMs}ms`,
          ),
        );
      }, options.timeoutMs);

      socket.on(event, onEvent);
    });
  }

  function expectNoEvent(
    socket: Socket,
    event: string,
    waitMs = 600,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const onEvent = (data: unknown) => {
        clearTimeout(timer);
        reject(
          new Error(`Unexpected WS event "${event}": ${JSON.stringify(data)}`),
        );
      };
      const timer = setTimeout(() => {
        socket.off(event, onEvent);
        resolve();
      }, waitMs);

      socket.once(event, onEvent);
    });
  }

  async function step(name: string, fn: () => Promise<void>): Promise<void> {
    const started = performance.now();
    try {
      await fn();
      const elapsed = Math.round(performance.now() - started);
      passedSteps += 1;
      console.log(`  ✓ ${passedSteps}. ${name} (${elapsed}ms)`);
    } catch (error) {
      const elapsed = Math.round(performance.now() - started);
      console.error(`  ✗ ${passedSteps + 1}. ${name} (${elapsed}ms)`);
      throw error;
    }
  }

  console.log(`\nRunning Listix E2E smoke test against ${options.baseUrl}\n`);
  const suiteStarted = performance.now();

  let owner!: SessionTokens;
  let collaborator!: SessionTokens;
  let ownerSocket!: Socket;
  let collaboratorSocket!: Socket;
  const listId = randomUUID();
  const itemId = randomUUID();
  let inviteCode = '';

  try {
    await step('Health & root endpoints respond OK', async () => {
      const root = await httpRequest<{ status: string; service: string }>(
        'GET',
        '/',
        {
          expectedStatus: 200,
        },
      );
      assert.equal(root.status, 'ok');
      assert.equal(root.service, 'listix-api');

      const health = await httpRequest<{
        status: string;
        info?: { database?: { status?: string } };
      }>('GET', '/health', { expectedStatus: 200 });
      assert.equal(health.status, 'ok');
      assert.equal(health.info?.database?.status, 'up');
    });

    await step(
      'Auth lifecycle: anonymous sign-in, /me, and token refresh',
      async () => {
        owner = await httpRequest<SessionTokens>(
          'POST',
          '/api/v1/auth/anonymous',
          {
            expectedStatus: 201,
          },
        );
        assert.ok(owner.userId);
        assert.ok(owner.accessToken);
        assert.ok(owner.refreshToken);
        ownerAccessToken = owner.accessToken;

        const me = await httpRequest<UserProfile>('GET', '/api/v1/auth/me', {
          token: owner.accessToken,
          expectedStatus: 200,
        });
        assert.equal(me.id, owner.userId);

        const refreshed = await httpRequest<SessionTokens>(
          'POST',
          '/api/v1/auth/refresh',
          {
            body: { refreshToken: owner.refreshToken },
            expectedStatus: 200,
          },
        );
        assert.equal(refreshed.userId, owner.userId);
        assert.notEqual(refreshed.refreshToken, owner.refreshToken);
        owner = refreshed;
        ownerAccessToken = owner.accessToken;

        const meAfterRefresh = await httpRequest<UserProfile>(
          'GET',
          '/api/v1/auth/me',
          {
            token: owner.accessToken,
            expectedStatus: 200,
          },
        );
        assert.equal(meAfterRefresh.id, owner.userId);

        collaborator = await httpRequest<SessionTokens>(
          'POST',
          '/api/v1/auth/anonymous',
          {
            expectedStatus: 201,
          },
        );
        assert.ok(collaborator.userId);
        assert.notEqual(collaborator.userId, owner.userId);
      },
    );

    await step(
      'WebSocket auth rejects invalid token and accepts valid token',
      async () => {
        const badSocket = io(`${options.baseUrl}/realtime`, {
          auth: { token: 'invalid.jwt.token' },
          transports: ['websocket'],
          reconnection: false,
          timeout: options.timeoutMs,
        });
        activeSockets.push(badSocket);

        const sessionError = await waitForEvent<{ errorCode: string }>(
          badSocket,
          'session.error',
        );
        assert.equal(sessionError.errorCode, 'UNAUTHENTICATED');

        ownerSocket = await connectRealtime(owner.accessToken);
        assert.equal(ownerSocket.connected, true);
      },
    );

    await step(
      'Lists CRUD, snapshot, and LWW conflict resolution',
      async () => {
        const t1 = new Date().toISOString();
        const created = await httpRequest<SyncListResponse>(
          'PUT',
          `/api/v1/lists/${listId}`,
          {
            token: owner.accessToken,
            body: {
              name: 'Smoke Test List',
              isStarred: false,
              position: 0,
              updatedAt: t1,
            },
            expectedStatus: 200,
          },
        );
        createdListId = listId;
        assert.equal(created.applied, true);
        assert.equal(created.created, true);
        assert.equal(created.list.name, 'Smoke Test List');

        const mine = await httpRequest<ListDto[]>('GET', '/api/v1/lists', {
          token: owner.accessToken,
          expectedStatus: 200,
        });
        assert.ok(mine.some((l) => l.id === listId));

        const snapshot = await httpRequest<ListSnapshotDto>(
          'GET',
          `/api/v1/lists/${listId}`,
          {
            token: owner.accessToken,
            expectedStatus: 200,
          },
        );
        assert.equal(snapshot.list.id, listId);
        assert.equal(snapshot.items.length, 0);
        assert.equal(snapshot.members.length, 1);
        assert.equal(snapshot.members[0].role, 'owner');

        const t2 = new Date(Date.now() + 2000).toISOString();
        const updated = await httpRequest<SyncListResponse>(
          'PUT',
          `/api/v1/lists/${listId}`,
          {
            token: owner.accessToken,
            body: {
              name: 'Smoke Test List (Updated)',
              isStarred: true,
              position: 1,
              updatedAt: t2,
            },
            expectedStatus: 200,
          },
        );
        assert.equal(updated.applied, true);
        assert.equal(updated.created, false);
        assert.equal(updated.list.isStarred, true);

        const staleTimestamp = new Date(Date.now() - 60_000).toISOString();
        const stale = await httpRequest<SyncListResponse>(
          'PUT',
          `/api/v1/lists/${listId}`,
          {
            token: owner.accessToken,
            body: {
              name: 'Stale Name',
              isStarred: false,
              position: 0,
              updatedAt: staleTimestamp,
            },
            expectedStatus: 200,
          },
        );
        assert.equal(stale.applied, false);
        assert.equal(stale.list.name, 'Smoke Test List (Updated)');
      },
    );

    await step('WebSocket room subscription enforces membership', async () => {
      const ownerAck = await emitWithAck<RealtimeSubscriptionAck>(
        ownerSocket,
        'list:subscribe',
        { listId },
      );
      assert.equal(ownerAck.ok, true);
      assert.equal(ownerAck.listId, listId);

      collaboratorSocket = await connectRealtime(collaborator.accessToken);
      const deniedAck = await emitWithAck<RealtimeSubscriptionAck>(
        collaboratorSocket,
        'list:subscribe',
        { listId },
      );
      assert.equal(deniedAck.ok, false);
      assert.equal(deniedAck.errorCode, 'LIST_ACCESS_DENIED');
    });

    await step(
      'Invites: create, validate, public landing page, and join',
      async () => {
        const invite = await httpRequest<CreateInviteResponse>(
          'POST',
          `/api/v1/lists/${listId}/invites`,
          {
            token: owner.accessToken,
            expectedStatus: 201,
          },
        );
        assert.ok(invite.inviteCode);
        assert.ok(invite.token);
        inviteCode = invite.inviteCode;

        const validation = await httpRequest<InviteValidationResponse>(
          'GET',
          `/api/v1/invites/${inviteCode}`,
          { expectedStatus: 200 },
        );
        assert.equal(validation.valid, true);
        assert.equal(validation.listName, 'Smoke Test List (Updated)');

        const landingJson = await httpRequest<InviteValidationResponse>(
          'GET',
          `/join/${inviteCode}?format=json`,
          { expectedStatus: 200 },
        );
        assert.equal(landingJson.valid, true);

        const landingHtml = await httpRequest<string>(
          'GET',
          `/join/${inviteCode}`,
          {
            headers: { Accept: 'text/html' },
            expectedStatus: 200,
            parseAs: 'text',
          },
        );
        assert.match(landingHtml, /<!doctype html>|<html/i);
        assert.ok(landingHtml.includes(inviteCode));

        const joined = await httpRequest<JoinListResponse>(
          'POST',
          '/api/v1/invites/join',
          {
            token: collaborator.accessToken,
            body: { credential: inviteCode },
            expectedStatus: 200,
          },
        );
        assert.equal(joined.alreadyMember, false);
        assert.equal(joined.list.id, listId);
        assert.equal(joined.members.length, 2);

        const subAck = await emitWithAck<RealtimeSubscriptionAck>(
          collaboratorSocket,
          'list:subscribe',
          { listId },
        );
        assert.equal(subAck.ok, true);
      },
    );

    await step(
      'Items CRUD & live WebSocket broadcasts between members',
      async () => {
        const collabEventPromise = waitForEvent<ListChangedBroadcastPayload>(
          collaboratorSocket,
          'list.changed',
          (e) =>
            e.entity === 'item' &&
            e.entityId === itemId &&
            e.action === 'upserted',
        );

        const t1 = new Date().toISOString();
        const upserted = await httpRequest<UpsertItemResponse>(
          'PUT',
          `/api/v1/lists/${listId}/items/${itemId}`,
          {
            token: owner.accessToken,
            body: {
              title: 'Oat Milk',
              isCompleted: false,
              position: 0,
              updatedAt: t1,
            },
            expectedStatus: 200,
          },
        );
        assert.equal(upserted.applied, true);
        assert.equal(upserted.item.title, 'Oat Milk');

        const collabEvent = await collabEventPromise;
        assert.equal(collabEvent.listId, listId);
        assert.equal(collabEvent.entity, 'item');
        assert.equal(collabEvent.entityId, itemId);
        assert.equal(collabEvent.action, 'upserted');

        const ownerEventPromise = waitForEvent<ListChangedBroadcastPayload>(
          ownerSocket,
          'list.changed',
          (e) =>
            e.entity === 'item' &&
            e.entityId === itemId &&
            e.action === 'upserted' &&
            e.data?.isCompleted === true,
        );
        const t2 = new Date(Date.now() + 2000).toISOString();
        const toggled = await httpRequest<UpsertItemResponse>(
          'PUT',
          `/api/v1/lists/${listId}/items/${itemId}`,
          {
            token: collaborator.accessToken,
            body: {
              title: 'Oat Milk',
              isCompleted: true,
              position: 0,
              updatedAt: t2,
            },
            expectedStatus: 200,
          },
        );
        assert.equal(toggled.applied, true);
        assert.equal(toggled.item.isCompleted, true);

        const ownerEvent = await ownerEventPromise;
        assert.equal(ownerEvent.entity, 'item');
        assert.equal(ownerEvent.entityId, itemId);
        assert.equal(ownerEvent.action, 'upserted');

        const deleteEventPromise = waitForEvent<ListChangedBroadcastPayload>(
          collaboratorSocket,
          'list.changed',
          (e) =>
            e.entity === 'item' &&
            e.entityId === itemId &&
            e.action === 'deleted',
        );
        const t3 = new Date(Date.now() + 4000).toISOString();
        const deleted = await httpRequest<DeleteItemResponse>(
          'DELETE',
          `/api/v1/lists/${listId}/items/${itemId}?deletedAt=${encodeURIComponent(t3)}`,
          {
            token: owner.accessToken,
            expectedStatus: 200,
          },
        );
        assert.equal(deleted.applied, true);

        const deleteEvent = await deleteEventPromise;
        assert.equal(deleteEvent.entity, 'item');
        assert.equal(deleteEvent.entityId, itemId);
        assert.equal(deleteEvent.action, 'deleted');
      },
    );

    await step(
      'Members role update, removal, WS eviction, and invite revocation',
      async () => {
        const members = await httpRequest<ListMemberDto[]>(
          'GET',
          `/api/v1/lists/${listId}/members`,
          {
            token: owner.accessToken,
            expectedStatus: 200,
          },
        );
        assert.equal(members.length, 2);

        const promoteEventPromise = waitForEvent<ListChangedBroadcastPayload>(
          collaboratorSocket,
          'list.changed',
          (e) =>
            e.entity === 'member' &&
            e.entityId === collaborator.userId &&
            e.action === 'upserted',
        );
        const promoted = await httpRequest<ListMemberDto>(
          'PATCH',
          `/api/v1/lists/${listId}/members/${collaborator.userId}`,
          {
            token: owner.accessToken,
            body: { role: 'admin' },
            expectedStatus: 200,
          },
        );
        assert.equal(promoted.role, 'admin');
        await promoteEventPromise;

        const removalEventPromise = waitForEvent<ListChangedBroadcastPayload>(
          collaboratorSocket,
          'list.changed',
          (e) =>
            e.entity === 'member' &&
            e.entityId === collaborator.userId &&
            e.action === 'deleted',
        );
        await httpRequest<void>(
          'DELETE',
          `/api/v1/lists/${listId}/members/${collaborator.userId}`,
          {
            token: owner.accessToken,
            expectedStatus: 204,
          },
        );

        const removalEvent = await removalEventPromise;
        assert.equal(removalEvent.entity, 'member');
        assert.equal(removalEvent.entityId, collaborator.userId);
        assert.equal(removalEvent.action, 'deleted');

        const noFurtherEvent = expectNoEvent(
          collaboratorSocket,
          'list.changed',
        );
        await httpRequest<UpsertItemResponse>(
          'PUT',
          `/api/v1/lists/${listId}/items/${randomUUID()}`,
          {
            token: owner.accessToken,
            body: {
              title: 'Post-eviction item',
              isCompleted: false,
              position: 1,
              updatedAt: new Date().toISOString(),
            },
            expectedStatus: 200,
          },
        );
        await noFurtherEvent;

        await httpRequest<void>(
          'DELETE',
          `/api/v1/lists/${listId}/invites/active`,
          {
            token: owner.accessToken,
            expectedStatus: 204,
          },
        );

        const revokedValidation = await httpRequest<InviteValidationResponse>(
          'GET',
          `/api/v1/invites/${inviteCode}`,
          { expectedStatus: 410 },
        );
        assert.equal(revokedValidation.valid, false);
      },
    );

    await step('Unsubscribe and delete list (cleanup)', async () => {
      const unsubAck = await emitWithAck<RealtimeSubscriptionAck>(
        ownerSocket,
        'list:unsubscribe',
        { listId },
      );
      assert.equal(unsubAck.ok, true);

      if (options.cleanup) {
        await httpRequest<void>('DELETE', `/api/v1/lists/${listId}`, {
          token: owner.accessToken,
          expectedStatus: 204,
        });
        listDeleted = true;

        await httpRequest<unknown>('GET', `/api/v1/lists/${listId}`, {
          token: owner.accessToken,
          expectedStatus: 404,
        });
      }
    });

    const totalMs = Math.round(performance.now() - suiteStarted);
    console.log(
      `\nAll ${passedSteps} smoke test steps passed in ${totalMs}ms.\n`,
    );
  } finally {
    for (const socket of activeSockets) {
      if (socket.connected) {
        socket.disconnect();
      }
    }

    if (options.cleanup && createdListId && ownerAccessToken && !listDeleted) {
      try {
        await httpRequest<void>('DELETE', `/api/v1/lists/${createdListId}`, {
          token: ownerAccessToken,
          expectedStatus: 204,
        });
        console.log(`  ↺ Cleaned up test list ${createdListId}`);
      } catch {
        // Best-effort cleanup on failure
      }
    }
  }
}

main().catch((error) => {
  console.error(
    '\nSmoke test failed:',
    error instanceof Error ? error.message : error,
  );
  process.exit(1);
});
