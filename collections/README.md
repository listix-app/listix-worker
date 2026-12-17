# Listix Worker API Collections & Live Smoke Script

This directory contains ready-to-use API collections for exploring and testing `listix-worker` manually or in CI, alongside the automated live E2E smoke script at `scripts/e2e-smoke.ts`.

---

## 1. Automated Live E2E Smoke Script (REST + WebSockets)

Run the full REST + Socket.IO (`/realtime`) verification against any running server (local, Docker, or Railway):

```bash
# Against local server (default: http://localhost:3000)
pnpm run test:smoke

# Against a deployed server
pnpm run test:smoke -- --url https://your-service.up.railway.app

# Verbose output or keep created test data for inspection
pnpm run test:smoke -- --url http://localhost:3000 --verbose --no-cleanup
```

### Flags & Environment Variables

| Flag                | Env Var            | Default                 | Description                            |
| :------------------ | :----------------- | :---------------------- | :------------------------------------- |
| `--url <url>`       | `BASE_URL`         | `http://localhost:3000` | Target API origin                      |
| `--timeout-ms <ms>` | `SMOKE_TIMEOUT_MS` | `5000`                  | Per-request / WS event timeout         |
| `--delay-ms <ms>`   | `SMOKE_DELAY_MS`   | `0`                     | Optional pause between HTTP requests   |
| `--no-cleanup`      | `SMOKE_NO_CLEANUP` | `false`                 | Skip deleting the test list at the end |
| `--verbose`, `-v`   | `SMOKE_VERBOSE`    | `false`                 | Print HTTP responses and WS payloads   |

---

## 2. Postman Collection v2.1 (Postman, Bruno, Insomnia, Hoppscotch)

Files in `collections/postman/`:

- `listix-worker.postman_collection.json` — All REST endpoints grouped by domain with automated pre-request/test scripts.
- `local.postman_environment.json` — Pre-configured for `http://localhost:3000`.
- `production.postman_environment.json` — Template for your Railway URL.

### Quick Start

1. Import `listix-worker.postman_collection.json` and one of the environment files into **Postman**, **Bruno**, **Insomnia**, or **Hoppscotch**.
2. Select the imported environment (update `baseUrl` if using Production).
3. Run requests in order:
   - **02 - Auth → Create Anonymous Owner Session** (auto-saves `accessToken`, `refreshToken`, `userId`).
   - **02 - Auth → Create Anonymous Collaborator Session** (auto-saves `collaboratorAccessToken`, `collaboratorUserId`).
   - **03 - Lists → Create List** (auto-generates `listId` and `isoNow`).
   - **04 - Items → Create / Toggle / Delete Item** (auto-generates `itemId`).
   - **05 - Invites & Public Web → Create Invite → Validate → Join List as Collaborator**.
   - **06 - Members → List / Promote / Remove or Leave**.
   - **03 - Lists → Soft Delete List** (cleanup).

---

## 3. Editor `.http` File (VS Code REST Client / JetBrains HTTP Client)

Open `collections/http/listix.http` in VS Code (with the **REST Client** extension) or any JetBrains IDE and click **Send Request** on each block in sequence. Tokens, UUIDs, ISO timestamps, and invite codes are chained automatically.

---

## 4. Testing Socket.IO (`/realtime`) Manually in Postman

Postman supports Socket.IO natively via **New → Socket.IO**:

1. **URL**: `{{baseUrl}}/realtime` (e.g. `http://localhost:3000/realtime` or `https://your-service.up.railway.app/realtime`).
2. **Handshake Authentication**:
   - In the **Headers** tab, add `Authorization: Bearer {{accessToken}}` (or pass `?token={{accessToken}}` in query params, or `{ "token": "{{accessToken}}" }` in the Socket.IO auth payload).
3. Click **Connect**.
4. Add listeners in the **Events** tab for:
   - `list.changed`
   - `session.error`
5. Emit events to test room subscriptions:
   - Event name: `list:subscribe` with JSON payload `{ "listId": "{{listId}}" }` (check **Ack** to see `{ "ok": true, "listId": "..." }`).
   - Trigger any list/item/member mutation via REST and watch `list.changed` arrive live.
   - Event name: `list:unsubscribe` with JSON payload `{ "listId": "{{listId}}" }`.
