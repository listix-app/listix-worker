# Listix Worker

Backend service for the **Listix** collaborative, offline-first shopping list application. Built with **NestJS**, **PostgreSQL (Prisma ORM)**, and **WebSockets (Socket.IO)** following **Clean Architecture** principles.

---

## Architecture & System Overview

Listix is designed offline-first: clients maintain local SQLite/embedded state and interact with the backend service when sharing or synchronizing lists with collaborators.

```
presentation (controllers, DTOs, Socket.IO gateways, error filters)
       ↓
application (services, transaction orchestrators, event publishers)
       ↓
     domain (entities, value objects, membership policies, domain errors)
       ↑
infrastructure (prisma repositories, crypto/hash adapters, system clocks)
```

### Core Capabilities:

1. **Anonymous Identity Management**: Secure device authentication using JWT access tokens (15-min TTL) and cryptographically hashed, rotatable refresh tokens (90-day TTL).
2. **Deterministic State Synchronization**: Last-Write-Wins (LWW) conflict resolution for shopping lists and items based on monotonic client timestamps (`updatedAt`). Supports soft deletion and item resurrection.
3. **Collaboration & Sharing Lifecycle**:
   - Short, human-friendly Crockford Base32 invite codes (`inviteCode`, 8 chars) and long URL tokens (`token`).
   - Strict 5-member limit per list (`MAX_LIST_MEMBERS = 5`).
   - Transactional PostgreSQL advisory locks (`pg_advisory_xact_lock`) ensuring serialized, race-free member joining.
4. **Realtime Broadcasts**: Live WebSocket room updates (`list.changed`) over `/realtime` via Socket.IO, with automatic client eviction when access is revoked.
5. **Platform-Agnostic Web Fallback**: Public web landing route (`/join/:credential`) offering universal deep-linking (`${APP_SCHEME}://join/${credential}`) and one-click code copying.

---

## Tech Stack

- **Runtime**: [Node.js](https://nodejs.org/) (v24 LTS)
- **Framework**: [NestJS](https://nestjs.com/) (v12)
- **Database**: [PostgreSQL](https://www.postgresql.org/) (v17)
- **ORM**: [Prisma](https://www.prisma.io/) (v7)
- **Realtime**: [Socket.IO](https://socket.io/)
- **Linter**: [oxlint](https://oxc.rs/) & [Prettier](https://prettier.io/)
- **Package Manager**: [pnpm](https://pnpm.io/) (v12)
- **Testing**: [Jest](https://jestjs.io/) & [Testcontainers](https://node.testcontainers.org/)
- **Containerization**: [Docker](https://www.docker.com/) (multi-stage Alpine builds)

---

## Getting Started

### Prerequisites

- **Node.js** >= 24.0.0
- **pnpm** >= 12.0.0
- **Docker** & **Docker Compose**

### 1. Installation

Clone the repository and install dependencies:

```bash
git clone https://github.com/listix-app/listix-worker.git
cd listix-worker
pnpm install
```

### 2. Environment Configuration

Copy the example environment file and adjust if necessary:

```bash
cp .env.example .env
```

| Variable                 | Description                                            | Default                                                              |
| :----------------------- | :----------------------------------------------------- | :------------------------------------------------------------------- |
| `NODE_ENV`               | Environment mode (`development`, `production`, `test`) | `development`                                                        |
| `PORT`                   | HTTP server listening port                             | `3000`                                                               |
| `DATABASE_URL`           | PostgreSQL connection string                           | `postgresql://postgres:postgres@localhost:5432/listix?schema=public` |
| `JWT_ACCESS_SECRET`      | Secret key for signing access tokens (>= 32 chars)     | —                                                                    |
| `JWT_ACCESS_TTL_SECONDS` | Access token lifespan in seconds                       | `900` (15 min)                                                       |
| `REFRESH_TOKEN_TTL_DAYS` | Refresh token lifespan in days                         | `90`                                                                 |
| `CORS_ORIGINS`           | Allowed CORS origins (comma-separated, or `*`)         | `*`                                                                  |
| `PUBLIC_BASE_URL`        | Public API base URL used for shareable invite links    | `http://localhost:3000`                                              |
| `INVITE_TTL_DAYS`        | Invite lifespan in days                                | `7`                                                                  |
| `ALLOWED_APP_IDS`        | Comma-separated allowed client app identifiers         | `listix-app`                                                         |
| `APP_SCHEME`             | Custom URI deep-link scheme                            | `listix`                                                             |
| `THROTTLE_TTL_MS`        | Rate limiting sliding window in ms                     | `60000` (1 min)                                                      |
| `THROTTLE_LIMIT`         | Max requests per IP in rate window                     | `30`                                                                 |

### 3. Start Database & Run Migrations

Start the local PostgreSQL container:

```bash
docker compose up -d postgres
```

Generate the Prisma Client and run migrations:

```bash
pnpm run db:migrate
```

### 4. Run the Application

```bash
# Start in watch mode for development
pnpm run start:dev

# Start in production mode
pnpm run start:prod
```

Once running, browse the API docs at <http://localhost:3000/api/docs>.

---

## API Documentation (Swagger / OpenAPI)

Interactive OpenAPI documentation is generated from the controllers and DTOs with `@nestjs/swagger` and served by the worker itself:

| Resource     | URL                                   |
| :----------- | :------------------------------------ |
| Swagger UI   | `http://localhost:3000/api/docs`      |
| OpenAPI JSON | `http://localhost:3000/api/docs-json` |

- Endpoints are grouped by tag: `auth`, `lists`, `items`, `members`, `invites`, `health`, `public-web`.
- Protected routes use the `access-token` bearer scheme. Call `POST /api/v1/auth/anonymous`, click **Authorize** in the UI, and paste the returned `accessToken`.
- Errors share a common response shape (`ErrorResponseDto`).
- Configuration lives in `src/shared/presentation/swagger.setup.ts`; new controllers must add `@ApiTags`, `@ApiOperation`, `@ApiResponse` and `@ApiBearerAuth('access-token')` (when authenticated), and DTOs must use `@ApiProperty`.
- The Realtime Gateway (Socket.IO) is not part of OpenAPI; see the section below.

---

## API & Gateway Surface

### REST Endpoints (`/api/v1`)

- `POST /api/v1/auth/anonymous`: Create a new anonymous user session.
- `POST /api/v1/auth/refresh`: Rotate refresh token and issue new session tokens.
- `GET /api/v1/auth/me`: Retrieve current authenticated user profile.
- `GET /api/v1/lists`: List all shopping lists the user belongs to.
- `PUT /api/v1/lists/:listId`: Create or sync a shopping list (Last-Write-Wins).
- `GET /api/v1/lists/:listId`: Retrieve complete list snapshot (list details, active items, members).
- `DELETE /api/v1/lists/:listId`: Soft-delete a list (managers/owners only).
- `PUT /api/v1/lists/:listId/items/:itemId`: Upsert an item (Last-Write-Wins, resurrection).
- `DELETE /api/v1/lists/:listId/items/:itemId`: Soft-delete an item.
- `POST /api/v1/lists/:listId/invites`: Create or rotate active invite for list.
- `DELETE /api/v1/lists/:listId/invites/active`: Revoke active invite link and code.
- `GET /api/v1/invites/:credential`: Validate invite code or token (rate-limited).
- `POST /api/v1/invites/join`: Join a list using an invite credential.
- `GET /api/v1/lists/:listId/members`: List the members of a list.
- `DELETE /api/v1/lists/:listId/members/me`: Leave a list.
- `PATCH /api/v1/lists/:listId/members/:userId`: Promote or demote member role.
- `DELETE /api/v1/lists/:listId/members/:userId`: Remove collaborator from list.

### Public & Health Routes

- `GET /join/:credential`: Universal HTML landing page with deep-link redirection and code fallback.
- `GET /health`: NestJS Terminus database liveness & health check.

### Realtime Gateway (`/realtime`)

- **Connection**: Requires `auth: { token: "<jwt_access_token>" }` in Socket.IO handshake.
- **Client Events**:
  - `list:subscribe` (`{ listId: string }`): Join list notification room.
  - `list:unsubscribe` (`{ listId: string }`): Leave list notification room.
- **Server Events**:
  - `list.changed`: Broadcasted when lists, items, or members are modified.
  - `session.error`: Emitted when connection token validation fails.

---

## Testing & API Collections

The project includes an extensive test suite verifying pure domain logic, membership invariants, rate limiting, and real PostgreSQL concurrent joins, as well as a live E2E smoke script and ready-to-use API collections:

```bash
# Run unit tests
pnpm run test

# Run end-to-end integration tests (real database)
pnpm run test:e2e

# Run test coverage
pnpm run test:cov

# Run live REST + Socket.IO E2E smoke test against a running server
pnpm run test:smoke
pnpm run test:smoke -- --url https://your-service.up.railway.app
```

For manual API exploration and smoke test options, see [collections/README.md](./collections/README.md) (includes a Postman v2.1 collection, local/production environments, and a VS Code / JetBrains `.http` file).

---

## Docker & Production Deployment

### Multi-Stage Dockerfile Targets

- **`migrate`**: Release job container running database migrations before traffic switch.
- **`runtime`**: Minimal production image running under non-root `node` user on Alpine.

```bash
# Build migrate target
docker build --target migrate -t listix-worker:migrate .

# Build runtime target
docker build --target runtime -t listix-worker:latest .
```

### Full Stack with Docker Compose

Run the entire stack (PostgreSQL with `pg_stat_statements` enabled + Migrations + API worker):

```bash
docker compose up --build
```

### Railway Deployment

Deployment configuration is defined in `railway.json`:

- **Builder**: `DOCKERFILE` (`Dockerfile`, final `runtime` stage)
- **Pre-Deploy Command**: `./node_modules/.bin/prisma migrate deploy` (runs Prisma migrations against PostgreSQL before traffic switches; no-op when no pending migrations exist, aborts deploy on failure)
- **Healthcheck**: `GET /health` (timeout: `60s`)

Required Railway service variables:

| Variable            | Value                                                              |
| :------------------ | :----------------------------------------------------------------- |
| `NODE_ENV`          | `production`                                                       |
| `DATABASE_URL`      | `${{Postgres.DATABASE_URL}}`                                       |
| `JWT_ACCESS_SECRET` | Random secret (>= 32 chars, e.g. `openssl rand -base64 48`)        |
| `PUBLIC_BASE_URL`   | `https://${{RAILWAY_PUBLIC_DOMAIN}}` (or custom `https://` domain) |
| `CORS_ORIGINS`      | `*` (or comma-separated origins)                                   |
| `ALLOWED_APP_IDS`   | `listix-app,listix-mobile,listix-web`                              |
| `APP_SCHEME`        | `listix`                                                           |

> Keep the Railway service at **1 replica** while Socket.IO uses the default in-memory adapter. Do not hardcode `PORT` (Railway injects it automatically).

---

## Code Quality & Standards

- **Linting**: Fast linting with `oxlint src/ test/ scripts/` via `pnpm run lint`.
- **Pre-commit**: Husky git hooks with `lint-staged` running `oxlint --fix` and `prettier --write`.
- **Commits**: Conventional Commits standard enforced via `commitlint`.

---

## License

This project is proprietary and confidential. All rights reserved.
