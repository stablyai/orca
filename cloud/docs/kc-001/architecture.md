# Kairo Cloud architecture — KC-001 (draft for independent review)

Status: **proposal**, not approved. Author: Engineering Coordinator (EC).
Evidence baseline: `Studio-Saelix/kairo` `a18a39dd45d` (origin/main, 2026-11-30); upstream `stablyai/orca` `8e3b3eb6363`; discovery reports KC-A1…A5.
Audience: independent reviewers (architecture + security), then the owner.

This document decides how Kairo gets an independently operated cloud for connectors, identity and delivery, and what the minimum credible deployment is. It is written to be falsified: every claim about existing code carries a path, every decision carries its cost.

---

## 1. What the code actually contains (verified)

| Fact | Evidence |
|---|---|
| The connector *client* is intact in Kairo | `src/main/connector-cloud/**` (~69 files); only test/branding strings changed since the fork (`git diff --stat 5126a8cd64b..HEAD -- src/main/connector-cloud` = +12/−12) |
| The connector *service* is not in either repo | `cloud/README.md`: "The hosted service is run by Orca and is not in this repository; Orca talks to it only through this contract" |
| The wire contract is public and complete enough to implement against | `cloud/packages/connector-contract/src/*` (~4.5k lines): paths in `connector-endpoints.ts`, deliveries in `delivery-messages.ts`, rules + `matchesTrigger` in `trigger-messages.ts`, hello in `hello-messages.ts` |
| One compile-time constant disables every hosted connector path | `src/shared/orca-cloud-policy.ts` `ORCA_HOSTED_CLOUD_CONFIGURED = false` → `getOrcaCloudAuthConfig()` unconfigured → `createConnectorCloud()` returns `null` |
| The desktop mints its connector token from the *auth* service, not the connector | `POST {api}/v1/desktop/auth/connector-token`, body `{machineId, hostKey?}` → `{connectorToken, expiresAt}`; token carries `(sub, mid)` = (account, machine) |
| Matching happens cloud-side | `matchesTrigger` (`trigger-messages.ts:212`) is shared contract code; the host re-checks rule ownership locally (`connector-triggers.ts`) |
| Relay and push servers are in-repo; identity service is not | `cloud/apps/relay` (+ ingress), `cloud/apps/push`; `login.onorca.dev` is absent from both repos |
| `cloud/apps/connector-wake` is Cloudflare-only and useless alone | Durable Object + wrangler; long polling is a supported fallback |
| Licence permits a hosted fork with the notice kept | MIT, © Lovecast Inc.; no trademark grant for the Orca name |
| Kairo is 488 upstream commits behind; `cloud/` differs from upstream by 11 files | KC-A1 §1, KC-A2 §5 |

Consequences: we are **not** self-hosting an existing connector backend (it does not exist publicly), and we are **not** inventing a new client protocol. We implement the published contract ourselves.

---

## 2. Decision: contract-preserving hybrid replacement

Replace only the three things that are missing, behind the interfaces Kairo already speaks:

1. **Identity service** — the `/v1/desktop/auth/*` surface (authorize, session, refresh, capabilities, profile, org, logout, connector-token), plus a JWKS the relay and wake services can trust later.
2. **Connector service** — `/v1/connector/*` for hello, poll, acks, events, and the GitHub link/connect routes, with the contract's delivery semantics.
3. **GitHub ingress** — a GitHub App webhook receiver that verifies signatures, normalizes to the contract's `ConnectorSourceEvent`, runs the shared matcher, and enqueues `trigger` deliveries.

Reuse as-is or later: upstream `cloud/apps/relay` (needs our issuer + JWKS and admin configuration), upstream `cloud/apps/push` (needs APNs/FCM credentials — out of scope), the contract package (imported, never copied).

Rejected alternatives:

- **Self-host the upstream cloud wholesale** — impossible: the connector service, auth service, Terraform and broker are in a private repo. What is public is relay, push and the wake worker, none of which serve connectors.
- **Build a new connector protocol and a new client path** — duplicates 4.5k lines of contract, breaks the existing Add Apps UI and every existing bot, and guarantees upstream drift.
- **Run Orca's hosted service with Kairo credentials** — violates the objective outright.
- **Put Composio in the critical path** — Composio events themselves require Orca's cloud ingress today (`composio-events-ingress.ts`), so it cannot be the v1 backbone. It stays optional.

---

## 3. Service topology

One deployable, three internal modules, plus Postgres. Not three microservices: the workload is a few hundred events/day for one team, and a single image is cheaper to operate, back up and reason about (constraint: resource-efficient, Compose-first, no Kubernetes).

```
                    GitHub App (Studio Saelix)
                            │ webhooks (HMAC)
                            ▼
   browser ──►  ┌──────────────────────────────┐
   (sign-in)    │  kairo-cloud (one image)      │
                │                              │
                │  auth     connector   github │
                │  ────     ─────────   ────── │
                │  OAuth2   hello/poll  webhook│
                │  PKCE     acks/events ingest │
                │  tokens   deliveries  match  │
                └──────────────┬───────────────┘
                               │ SQL
                        ┌──────▼──────┐
                        │ PostgreSQL  │  queue + identity + links
                        └─────────────┘
                               ▲
                               │ long poll (HTTPS, Bearer connector token)
                     Kairo desktop on the owner's host
                               │
                               └── existing automations → existing bots → local agent
```

- **auth**: account sign-in, session issuance/rotation, machine registration, connector-token mint, capability flags, JWKS.
- **connector**: hello snapshot, rule storage, long poll, acks, delivery queue, GitHub link state, connect trips, events/replies (v1: accept and persist, minimal processing).
- **github**: App installation tracking, webhook verification, normalization, matching, enqueue.

They share one process and one transaction boundary. Module boundaries are directories, not network hops.

**Extension boundary for Miotsu/Sencho (Workstream G):** a future source is (a) a webhook receiver that normalizes into `ConnectorSourceEvent`, (b) rows in the same delivery queue, (c) bot rules already express it as a `source` string. Nothing else in the service needs to change, and no Kairo client change is needed for a new source we serve with the same delivery kinds. We will not build speculative Miotsu/Sencho code now.

---

## 4. Stack

| Choice | Decision | Why |
|---|---|---|
| Language | TypeScript on Node 24 | same as `cloud/` and the contract package; one type system end to end |
| HTTP | Hono + `@hono/node-server` | already used by `cloud/apps/relay` and `cloud/apps/push`; small, no codegen |
| Validation | `zod` schemas from `@orca-cloud/connector-contract` | reusing the contract *is* the compatibility guarantee |
| DB | PostgreSQL 17 | durable queue, JSONB payloads, `LISTEN/NOTIFY`, mature backup story; matches relay/push precedent |
| DB access | `pg` with plain SQL + versioned migrations | no ORM; the schema is small and reviewed by hand |
| JWT | `jose` (ES256, JWKS endpoint) | standard, auditable; needed for relay/wake compatibility later |
| Password hashing | Node `crypto.scrypt` (N=2^15, r=8, p=1) | no native dependency, no ARM64 build risk |
| HTTP client (GitHub) | built-in `fetch` | no dependency |
| Testing | `vitest` + `node:test` interop, contract fixtures from `cloud/packages/connector-contract/src/test-fixtures` | fixtures already exist for webhooks and deliveries |
| Container | `node:24.22.2-alpine` multi-arch, non-root, read-only rootfs where possible | match `cloud/` pins; verify `linux/arm64` digest at build time |

Explicitly rejected: Redis, Kafka, RabbitMQ (Postgres `SKIP LOCKED` + `NOTIFY` covers the workload), an ORM, a second language, Kubernetes.

---

## 5. Identity model

Single-tenant by construction; multi-account capable by schema, not by feature.

- **Account** — one Studio Saelix owner initially. Fields: id, email, display name, password hash (scrypt), optional TOTP secret, disabled flag, created/last-login timestamps. Accounts are created by an operator CLI inside the container (`kairo-cloud account create`), never by a public sign-up form.
- **Session** — OAuth2 authorization-code + PKCE, exactly the parameters the desktop sends (`client_id`, `response_type=code`, `redirect_uri`, `scope`, `nonce`, `state`, `code_challenge`, `code_challenge_method`, `local_profile_id`, `machine_label`, `machine_platform`, `sign_in_from`). One-use codes, 60 s lifetime, bound to the PKCE challenge and redirect URI.
- **Tokens** — access token: ES256 JWT, 15 min, `aud=kairo-cloud-api`; refresh token: opaque 32-byte random, hashed (SHA-256) at rest, rotating with reuse detection (a reused refresh token revokes the session). Session response shape is fixed by the client: `{accessToken, refreshToken, expiresAt, cloud:{cloudProfileId,userId,email,displayName?,activeOrgId?,activeOrgName?,linkedAt?}, organizations[], capabilities:{flags,refreshedAt}}` (`profile-cloud-client.ts:166`).
- **Machine** — `(account_id, machine_id)` where `machine_id` is the desktop's per-install id. Registered on first connector-token mint; carries name, platform, created/last-seen, revoked flag.
- **Connector token** — ES256 JWT, 5 min, claims `{sub: accountId, mid: machineId, aud: 'kairo-connector', iss, iat, exp, jti}`. Minted only against a live session and a registered, non-revoked machine. The connector service verifies signature, `aud`, `exp` and that `(sub, mid)` is still registered — this is the only identity the connector routes trust.
- **Host key proof** — optional capability. We do **not** advertise `connector.hostKey` in v1; the client then sends `{machineId}` only (`connector-token-mint.ts:209`). The Ed25519 proof context (`orca-connector-host-proof/v1`) is implemented later behind the same capability flag, without a client change.
- **Capabilities** — `flags: {}` plus `refreshedAt` in v1. No team policy, no console origin, no `relay.use`. Rationale: every flag we set is a promise; an absent flag is the client's existing default.

Authorization: every connector request is scoped by the token's `(sub, mid)`. There is no route that takes a machine id from the body. GitHub links are account-scoped; installations are account-scoped and filtered by `bot.sharedAppWorkspaces` sent in the hello.

Why not an off-the-shelf IdP (Zitadel/Keycloak/Authentik/Ory): the desktop expects Orca-specific endpoints, an Orca-shaped session object, a connector-token mint with `(sub, mid)` semantics, and capability flags. An external IdP would still need a bespoke adapter service in front — that adapter is 80% of the work and adds an operational dependency, a second database, and a second upgrade path. We do use standard primitives (OAuth2 code+PKCE, JWT/JWKS, scrypt, TOTP), so replacing the auth module with an OIDC provider later stays possible behind the same endpoints. This is recorded as ADR-0004 and is a decision the owner may overrule at the gate.

---

## 6. Connector service: the wire we must speak

All routes take `Authorization: Bearer <connector token>`. Errors are `{error, reason?, message?}` with the contract's codes; `409 hello_required` for a stale `helloRev`; `401` forces one token re-mint on the client.

| Route | v1 behaviour |
|---|---|
| `PUT /v1/connector/hello` | Replace the host's bot and rule snapshot atomically; allocate a new monotonically increasing `helloRev`; return `{helloRev, features:[...]}`. Unknown rule fields are dropped, never the hello. |
| `POST /v1/connector/poll` | Long poll (hold ≤ 50 s). Return queued deliveries for `(sub, mid)`, at most 20 and ≤ 8 MiB; `unsettled` only in the first poll after a hello; `serverNow`; `holdMs`. |
| `POST /v1/connector/acks` | `received` stops the 30 s lease; `done` settles (first `done` wins) and releases the conversation's next delivery. |
| `POST /v1/connector/events` | Accept batches, persist `snapshot` high-water mark, return 204. Nothing downstream in v1. |
| `POST /v1/connector/replies` | Accept and persist; return 204. Results still reach the user through the bot's local chat. |
| `POST /v1/connector/actions` | Return `{ok:false,error:'unsupported'}` for v1 verbs we do not implement, so a bot degrades instead of hanging. |
| `GET /v1/connector/github/state` | `{installUrl, account, installations[], defaultBotId}` from stored links. |
| `POST /v1/connector/github/connect` | Create a one-use trip, return `{authorizeUrl}` pointing at our OAuth start. |
| `POST /v1/connector/github/connect/redeem` | Finish the trip: exchange our code, store the identity link, return `{identity, install}`. |
| `DELETE /v1/connector/github/link`, `PUT /github/default-bot`, `GET /github/users` | Implemented against stored links. |
| `PUT /v1/connector/bot-pages` | Store staged pages (10 min TTL) for accounts with more than 20 bots. Deferred to phase 2; harmless for ≤ 20 bots. |
| Slack, Linear, access requests, shares, links, webhooks | Not in v1. Return the contract's `unknown`/`unsupported` shape so the client disables the affordance rather than erroring. |

**Feature negotiation.** The hello answer's `features[]` gates what the client sends: `triggers.own`, `triggers.github2`, `places`, `refs`, `botPages`, `wake`. v1 advertises only what it implements — `triggers.own` and `refs` — so a newer client degrades instead of sending fields we cannot match.

---

## 7. Delivery queue

One table, `deliveries`, with the contract's semantics encoded as constraints rather than conventions:

- `(account_id, machine_id, conversation_key, seq)` unique; per-conversation FIFO by `seq`.
- State machine `queued → received → done | expired`; a row is eligible when `lease_until IS NULL OR lease_until < now()`.
- 30 s lease on handout (`leaseMs`), 30 s grace after `expiresAt` (`leasedExpiryGraceMs`), trigger TTL `min(graceMinutes, 24 h)`.
- Idempotency: unique `(machine_id, dedupe_key)` where `dedupe_key = source:event.key`. A webhook redelivery cannot create a second run.
- Poll uses `FOR UPDATE SKIP LOCKED` for handoff and `LISTEN/NOTIFY` (`kairo_delivery`) to wake a held poll instead of a busy loop; the hold also re-checks at 1 s.
- Ack of `done` releases the conversation's next row in the same transaction.

Ordering guarantee stated precisely: **per conversation, at most one unsettled delivery**, same as the client assumes (`connector-delivery-acks.ts:47-56`). No global ordering, no cross-conversation fairness promise beyond FIFO by `created_at`.

Failure behaviour: a delivery that is never `done` is re-leased (triggers are `done`-only on the client). Expired rows are retained 7 days for audit, then pruned by a maintenance job.

---

## 8. GitHub integration

**Identity and permissions.** A Studio Saelix-owned GitHub App with user authorization enabled; least-privilege permissions and the exact registration sheet are in `cloud/docs/kc-001/github-app-requirements.md`. The bot does not post as the App in v1 — automation runs use the owner's local `gh`, exactly as today. Write permissions are therefore not requested.

**Connect trip.** `POST /github/connect` mints a trip id bound to `(sub, mid)`, with a 10-minute TTL, and returns our `/oauth/github/start?trip=…`. The browser goes to GitHub (App user authorization), returns to `/oauth/github/callback`, where we exchange the code, read `/user`, upsert `github_links`, record installation access, and redirect to the desktop's loopback `http://127.0.0.1:<port>/connector/done?r=<code>&n=<nonce>`. The redeem route verifies the one-use code and nonce and returns `{identity:{userId,name,handle,email?}, install}`.

**Webhook ingest.** `POST /webhooks/github`:
1. Read the raw body; verify `X-Hub-Signature-256` (HMAC-SHA256, constant-time) before parsing. Reject over 5 MB.
2. Dedupe on `X-GitHub-Delivery` for 7 days; a duplicate returns 204 and does nothing.
3. Resolve `installation.id` → account; drop unknown or suspended installations.
4. Normalize to `ConnectorSourceEvent` per the mapping table in `github-app-requirements.md` (`pr_opened`, `pr_pushed`, `pr_merged`, `pr_closed`, `pr_ready`, `review`, `review_comment`, `ci_failed`, `labeled`).
5. Match against the account's stored rules with the shared `matchesTrigger`, including `TriggerBot{botUserId, ownerUserId}` from the account's GitHub link.
6. Enqueue one `trigger` delivery per matched rule for the host that listed it, with `expiresAt = now + min(graceMinutes, 24h)`.

Ordering: persist, then answer 2xx. If enqueue fails, answer 503 so GitHub retries.

**Acceptance scenario.** PR opened → `pr_opened` → rule `{source:'github', event:'pr_opened', in:['github:<inst>:<repoId>'], fromOwner:true}` → delivery to the host → existing automation → existing bot → local agent → result in the bot's chat. Duplicate protection exists at three layers: GitHub delivery id, `(machine, dedupe_key)`, and the client's `event.key` run ledger.

---

## 9. Security model

Trust boundaries: browser ↔ auth; desktop ↔ connector (TLS + bearer JWT); GitHub ↔ webhook (HMAC); service ↔ Postgres (private network); service ↔ GitHub API (App JWT, installation tokens).

Controls required in v1:

- **Tokens**: ES256, short-lived, `aud`-checked, `jti` for revocation, key rotation with a JWKS `kid` overlap window.
- **Session storage**: refresh tokens hashed; access tokens never logged; `Authorization` headers redacted in request logs.
- **Webhook**: HMAC verify, replay dedupe window, size cap, JSON schema parse, unknown installation rejected; no user-controlled URL is fetched (no SSRF surface in v1).
- **Isolation**: every query keyed by `(account_id, machine_id)` from the token; integration tests must prove host A cannot poll host B's deliveries and cannot ack them.
- **Rate limits**: per-token on poll/mint, per-IP on auth endpoints, max body sizes; `Retry-After` honoured.
- **Prompt-injection exposure**: event text is attacker-controlled by definition. The service truncates to 4096 chars, strips control/bidi characters from `text`, `actor`, `place`, `url`, and never merges provider text into system instructions. The client already fences it; we do not rely on the fence alone.
- **Audit**: append-only `audit_events` for sign-in, token mint, link/unlink, hello, delivery outcome, webhook reject; readable by the owner, retained 90 days.
- **Secrets**: env/`docker secret` only; no secret in the repo, in logs, or in the database in plaintext (provider tokens encrypted with a key from env).
- **Failure closed**: no route works without a valid token except `/healthz`, `/readyz`, `/.well-known/jwks.json`, the OAuth endpoints and the webhook (which verifies HMAC).

Residual risks accepted for v1 and documented: no per-delivery signature beyond TLS (contract has none); owner-authority automation runs on untrusted PR text (existing Kairo behaviour, mitigated by fence + permission mode); single-account tenancy means a compromise is total.

---

## 10. Deployment

Target: one ARM64 Ubuntu VM (OCI), Docker Compose, Sencho-managed lifecycle.

```
caddy        :443 → kairo-cloud:8080        TLS, HSTS, body limits
kairo-cloud  :8080  (internal only)         app, migrations on start (opt-in)
postgres     :5432  (internal only)         volume pgdata
backup        cron sidecar                  pg_dump → age-encrypted → off-host bucket
```

Minimum resources: 2 vCPU / 4 GB RAM / 40 GB disk for the service + Postgres; the app itself idles under 150 MB. ARM64 verification is a build-time gate (`docker buildx build --platform linux/arm64` plus a smoke run), not an assumption.

Operational requirements: `/healthz` (process), `/readyz` (DB + migration version), structured JSON logs with request ids, graceful shutdown draining in-flight polls, migrations as an explicit one-shot command (`kairo-cloud migrate`) that the Compose start depends on, backup/restore rehearsal, upgrade = pull image + migrate + restart with the previous image kept for rollback.

Ingress: HTTPS only, one hostname (`kairo.saelix.com` provisional), HSTS, no directory listing, webhook path rate-limited but not authenticated by cookie. No public exposure until the owner authorizes it.

---

## 11. Client-side change (minimum divergence)

The single policy seam changes, nothing else in the protocol path:

- Add `src/shared/kairo-cloud-policy.ts` with `KAIRO_CLOUD_CONFIGURED` (build-time, true for Kairo releases) and endpoint resolution: `KAIRO_CLOUD_API_URL`, `KAIRO_CLOUD_CONNECTOR_URL` (https only, packaged builds included).
- `getOrcaCloudAuthConfig()` consults the Kairo policy instead of `ORCA_HOSTED_CLOUD_CONFIGURED`. The Orca policy keeps gating telemetry, diagnostics, feedback, artifacts, skills, updater — those stay **off**.
- `resolveConnectorOrigin()` prefers the Kairo connector URL.
- No change to the OAuth flow, the connector client, the delivery protocol, the automation engine, or the Add Apps UI.
- `GITHUB_BOT_MENTION` stays a constant in v1 (`@kairo-bots` is a copy change, not a protocol change) — the App's handle is a display detail we set at registration.

This keeps the fork's divergence at ~4 files for C3, and keeps `ORCA_HOSTED_CLOUD_CONFIGURED=false` meaning "no Orca-operated service", which is the intent the original policy was protecting.

---

## 12. Repository placement

v1 lives in `cloud/apps/kairo-cloud` inside the Kairo repo, importing `@orca-cloud/connector-contract` as a workspace dependency. Reasons: the contract is here; drift becomes a compile error; one PR reviews protocol and consumer together; no new repo (owner gate) and no package publishing.

Cost: `cloud/` is upstream-owned, so new files are additive and touched upstream files stay untouched — rebase friction stays near zero because upstream edits `cloud/apps/*` per service and never `cloud/apps/kairo-cloud`.

Exit path (recorded, not executed): when the service stabilises or a second consumer appears, move it to `Studio-Saelix/kairo-cloud` and publish the contract as a versioned package. That move is a mechanical extraction because the service has no imports from `src/`.

---

## 13. Upstream synchronisation

- Contract: we import Kairo's `cloud/packages/connector-contract` at the fork point `a18a39dd45d`. Upstream is 11 files ahead in `cloud/` and 488 commits ahead overall. We pin the contract version in the service (`contract: 1` in hello) and re-run the contract fixtures before any upstream merge.
- Our server code never imports from `src/`, so a desktop rebase cannot break it.
- The client change is confined to one policy file plus two call sites, so an upstream merge of `profile-cloud-auth-config.ts` stays a small conflict.
- A monthly upstream sync task compares `cloud/packages/connector-contract` and `src/main/connector-cloud` and files drift.

---

## 14. Phases and acceptance mapping

| Phase | Deliverable | Acceptance criterion (§18) |
|---|---|---|
| P1 | Service skeleton, DB schema/migrations, health, config validation, Compose, ARM64 build | ARM64 Compose documented and tested |
| P2 | Identity: OAuth2+PKCE, sessions, connector-token mint, JWKS, account CLI | Independent authentication works; endpoint configurable |
| P3 | Connector: hello/poll/acks/deliveries, isolation tests | Authorized hosts connect; duplicates controlled |
| P4 | GitHub App: connect trip, link state, webhook ingest, matcher | GitHub configurable; events authenticated and processed |
| P5 | Client seam (C3) + end-to-end fixture → live automation | Existing automation invokes existing bot on the host |
| P6 | Ops: backup/restore drill, restart/recovery test, docs | Restart and recovery verified |
| P7 | Independent security + reliability review, remediation | Reviewers verified; CI green |
| P8 | Live OCI deployment after owner approval | Operational completion (not claimed before) |

---

## 15. Owner decisions required

1. **Repo placement**: approve development in `cloud/apps/kairo-cloud` for v1, with `Studio-Saelix/kairo-cloud` deferred (recommended), or require the separate repo now.
2. **Identity**: approve the bespoke OAuth2 service (recommended for contract fit) or mandate an external IdP behind an adapter.
3. **GitHub App**: org vs personal ownership; approve the provisional webhook/redirect host before registration; confirm no write permissions in v1.
4. **Repo visibility / hosting**: where the service's releases and deployment manifests live; who may read them.
5. **First live deployment**: OCI host, DNS change and public exposure are separate approvals.

---

## 16. ADR index

| ADR | Decision |
|---|---|
| 0001 | Contract-preserving hybrid replacement; no new client protocol |
| 0002 | One deployable modular service, not three microservices |
| 0003 | TypeScript/Node 24 + Hono + PostgreSQL; no Redis/Kafka/ORM |
| 0004 | Bespoke OAuth2/PKCE identity service behind the existing endpoints |
| 0005 | GitHub App with least privilege; bots act as the owner via local `gh` |
| 0006 | Postgres-backed delivery queue with per-conversation FIFO and idempotency keys |
| 0007 | Service lives in `cloud/apps/kairo-cloud`; extraction deferred |
| 0008 | Relay deferred; upstream relay reusable with our issuer when needed |
| 0009 | Client seam: Kairo cloud policy replaces the Orca hosted-cloud constant |
| 0010 | Deferred surfaces (Slack, Linear, shares, bot pages, wake) with fail-soft behaviour |
