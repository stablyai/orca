# Phase 2 design: Slack Socket Mode ingress in quibo-engine

> **Status: implemented behind feature flag (\`QUIBO_SLACK_SOCKET_MODE=1\`, merged in PR #425).** Disabled by default with no tokens; awaits Omar creating the Slack app and providing \`SLACK_APP_TOKEN\` + \`SLACK_BOT_TOKEN\`.

## Why

- Orca's built-in Slack connector routes through Orca Cloud (`connector-cloud`) and inherits Orca Bots' broad default access.
- Running **Slack Socket Mode** directly inside `quibo-engine` on the Mac mini gives us:
  1. **Zero Orca Cloud dependency** (outbound WebSocket directly to Slack).
  2. **Zero public inbound ports** (safe behind home NAT / Tailscale).
  3. **Strict deny-by-default RBAC** in `quibo-engine` before any message reaches an Orca Bot or resolves a human gate.

## Flow

```mermaid
flowchart LR
  SL["Slack (#lh-factory-alerts / DM)"] <-->|Socket Mode WS| SM["quibo-engine Slack ingress"]
  SM --> RBAC["Least-privilege RBAC + Postgres member map"]
  RBAC -->|Denied| IGN["Log audit & refuse"]
  RBAC -->|Read / query| AD["Orca Adapter (lh-prod)"]
  RBAC -->|Omar signed gate| PG[("Postgres signed approval")]
  PG --> AD
```

## Components (proposed under `src/packages/quibo-engine/src/slack/`)

| File (proposed)       | Responsibility                                                                                                                                                         |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `socket-client.ts`    | Maintains outbound Slack Socket Mode WebSocket using `SLACK_APP_TOKEN` (`xapp-...`), acknowledges envelopes within 3 s, reconnects with backoff.                       |
| `member-map.ts`       | Maps Slack `user_id` + `team_id` to a Postgres `org_id`, `member_id`, and `OrcaRole`. Unmapped users default to `anonymous` (denied).                                  |
| `needs-you-mirror.ts` | Posts new `Needs you` gates (spec, merge, deploy, agent question) to the org's configured channel (e.g. `#lh-factory-alerts`) using `SLACK_BOT_TOKEN` (`xoxb-...`).    |
| `gate-actions.ts`     | Handles interactive button/reply approvals: verifies `caller.role === 'owner'`, records a signed Postgres approval event first, then calls `adapter.resolveHumanGate`. |

## Security & RBAC rules

- **Default deny:** any Slack user not explicitly mapped in Postgres is rejected and audited.
- **No full-access inheritance:** `slack-member` can only query status (`read`); only `owner` (Omar) can approve human gates (`spec`, `merge`, `deploy`).
- **Per-org scoping:** one Slack app / channel binding per org (`lh-prod` vs `qb-personal`), never shared.
- **Secrets:** `SLACK_APP_TOKEN` and `SLACK_BOT_TOKEN` live in the host's encrypted secret store / env only — never committed or printed.

## Prerequisites needing Omar

1. Create a Slack App in the Learning Heroes workspace with **Socket Mode enabled**.
2. Grant minimal scopes: `chat:write`, `channels:history`, `app_mentions:read`, `im:history`, plus App-Level Token scope `connections:write`.
3. Provide `SLACK_APP_TOKEN` and `SLACK_BOT_TOKEN` to the Mac mini secret store and invite the bot to `#lh-factory-alerts`.

## Alternative evaluated: Option C (self-hosted local Orca Cloud shim)

Before committing exclusively to Option A, we evaluated **Option C**: running a minimal local HTTP server inside `quibo-engine` on the Mac mini that implements Orca's public `connector-contract` + minimal desktop auth endpoints so Orca's **native** Slack, GitHub, and webhook connectors talk to _our_ server on the mini instead of Stably's hosted Orca Cloud.

### What is actually in the Orca repo

1. **Configurable cloud endpoints (`src/main/orca-profiles/cloud-auth/profile-cloud-auth-config.ts`):**
   - Orca reads `ORCA_CLOUD_API_URL`, `ORCA_CLOUD_AUTH_URL`, `ORCA_CLOUD_AUTHORIZE_URL`, `ORCA_CLOUD_SESSION_URL`, `ORCA_CLOUD_REFRESH_URL`, `ORCA_CLOUD_CAPABILITIES_URL`, `ORCA_CLOUD_PROFILE_URL`, `ORCA_CLOUD_ORG_URL`, `ORCA_CLOUD_LOGOUT_URL`, `ORCA_CLOUD_RELAY_TOKEN_URL`, `ORCA_CLOUD_CONNECTOR_TOKEN_URL`, `ORCA_CLOUD_RELAY_DIRECTOR_URL`, and `ORCA_CLOUD_CLIENT_ID`.
   - Caveats: `allowLoopbackHttp = !packaged` (packaged builds reject plain `http://127.0.0.1` and require HTTPS, e.g. Tailscale TLS or a local trusted cert), and `packaged && managed` ignores env overrides and pins Stably's first-party URLs.
2. **Public wire contract (`cloud/packages/connector-contract`):**
   - The Zod wire schemas are public (**35 source files, ~7,392 lines**) alongside `src/shared/connectors/connector-cloud-paths.ts` (16 route families: `hello`, `poll`, `acks`, `events`, `replies`, `item-asks`, `slack/grants`, `bots`, `bot-pages`, `linear`, `github`, `slack`, `discord`, `access-requests`, `links`, `shares`) and `connector-cloud-features.ts` (feature-flag negotiation on `hello`).
   - The **hosted connector-cloud server and auth server (`login.onorca.dev`) are private** (not in the repo).
3. **Self-hostable cloud apps already open source in `cloud/apps/`:**
   - `cloud/apps/relay` (Node/Hono + Postgres) — mobile remote-access relay (plus `relay-edge`, `relay-ingress`, `relay-fence-broker`).
   - `cloud/apps/push` (Node/Hono + Postgres) — push notification gateway.
   - `cloud/apps/connector-wake` (Cloudflare Worker) — wake signaling for connector polling.
   - So if we ever want self-hosted mobile relay or push notifications later, those services already exist in the repo and do not need to be reverse-engineered; only `connector-cloud` and auth are private.

### Could `quibo-engine` implement Option C locally?

**Yes, technically feasible**, because `hello` negotiates `CONNECTOR_CLOUD_FEATURES` and an implementation only needs to advertise the subset it supports (e.g. `hello`, `poll`, `acks`, `events`, `replies`, `bots/:id/slack`, plus minimal OAuth/PKCE or dev-auth token endpoints for `authorize`, `session`, `refresh`, `capabilities`, `profile`, `connectorToken`). However, our local shim would _still_ have to hold the Slack Socket Mode / Events API connection, translate Slack events into Orca's `delivery-messages` / `event-messages` envelopes, render Orca's `slack-card` Block Kit schema, and manage connector tokens + polling + acks.

### Comparison: Option A vs Option C

| Dimension                              | Option A: `quibo-engine` Slack Socket Mode + Adapter (chosen)                                                                                  | Option C: Local `connector-contract` + auth shim in `quibo-engine`                                                                                                                                                                                                                                      |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Implementation effort**              | **Low (~4 small files, ~300-500 LOC).** Direct Slack Socket Mode WS -> RBAC -> `OrcaAdapter`.                                                  | **Medium-High (~1,500-3,000+ LOC).** Must implement desktop auth endpoints (PKCE/session/refresh/capabilities/connectorToken), `hello`/`poll`/`acks`/`events`/`replies`, Slack card rendering (`slack-card.ts`), HTTPS cert for packaged builds, and per-connector routes if GitHub/webhooks are added. |
| **Upstream-drift risk**                | **Very low.** Depends only on our narrow `OrcaAdapter` boundary (`invoke` / `stream` / `resolveHumanGate`).                                    | **Medium-High.** Every upstream Orca rebase can bump `connector-contract` schemas, add required auth/capability fields, or change `hello`/`poll`/`slack-card` semantics — forcing us to chase a private server's protocol.                                                                              |
| **Orca UX kept**                       | None of Orca's built-in Slack/GitHub/webhook Settings UI; Quibo owns the UI, RBAC, and `Needs you` cards cleanly.                              | **Keeps Orca's native desktop Connector UI**, native Slack question cards (`item.ask.card`), native thread ownership, and native GitHub/webhook trigger rules inside Orca's UI.                                                                                                                         |
| **RBAC & Quibo control**               | **Strongest.** Strict deny-by-default RBAC and Postgres-signed approvals happen _before_ any call enters Orca. Zero Orca sign-in state needed. | **Weaker / split.** Orca's own "Who can ask" / access-request model lives inside Orca alongside Quibo's RBAC; we must still enforce Quibo RBAC inside the shim and reconcile two permission models.                                                                                                     |
| **Operational footprint (16 GB mini)** | **Minimal.** Single outbound WebSocket inside `quibo-engine`; no extra auth service or Postgres tables for Orca sessions.                      | **Heavier.** Extra local HTTPS auth + connector-poll server; if paired with `cloud/apps/relay` + `push`, adds more processes on the 16 GB mini.                                                                                                                                                         |

### Verdict

**Keep Option A as the primary architecture.** Option A is far simpler, keeps all RBAC and signed approval state in Quibo, avoids chasing a 7.4k-line private server contract across upstream Orca upgrades, and keeps every Orca profile completely signed out. Revisit Option C only if Omar later decides that Orca's native in-app Slack/GitHub/webhook settings UI and native Slack question cards are worth maintaining a local `connector-contract` server.
