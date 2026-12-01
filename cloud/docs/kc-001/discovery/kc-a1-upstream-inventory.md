# KC-A1 — Upstream cloud inventory

Read-only at `8e3b3eb6363769f4e674c7a359ea32e0fd6b80e3`. `git fetch upstream --prune` printed `unable to update local ref` for other branches; `git rev-parse upstream/main` and `git cat-file -t` both resolved this sha. Worktree was not modified.

## 1. Baseline

| Item | Value | Evidence |
| --- | --- | --- |
| Upstream sha | `8e3b3eb6363769f4e674c7a359ea32e0fd6b80e3` | `git log -1`: 2026-11-30 16:21:55 -0800, `fix(bots): … (#53433)` |
| App version | `1.4.214` (`name`: `orca`) | `package.json:2-3` |
| Cloud packages | all `0.0.0`, `private` | `cloud/package.json:2-4` |
| Node | `>=24 <27`, pin `24.22.2`, pnpm `12.18.0` | `cloud/package.json:21-24`, `cloud/.node-version` |
| Tree | 386 files under `cloud/` | `git ls-tree -r --name-only <sha> cloud` |
| Local `main` | `d29087eb…` (2026-11-29), package name `kairo`, version `1.4.214` | `git log -1 main`; `package.json` on that commit |
| `cloud/` vs local `main` | **Differs.** Same 386 files. `git diff --stat d29087eb 8e3b3eb -- cloud`: 11 files, +78/−31 | `connector-wake/package.json`, `relay-edge/{package,tsconfig}.json`, `relay-edge/wrangler.jsonc`, connector-contract `action-messages.ts`, `delivery-messages.ts`, `hello-messages.ts`, `trigger-messages.ts`, two tests, `cloud/pnpm-lock.yaml` |
| Merge base | `5126a8cd64b3d8eaa7670879ba90ba8f30af13ee` | `git merge-base` |

Independent pnpm workspace (`cloud/pnpm-workspace.yaml:1-3`). Run from `cloud/` (`cloud/README.md:9-10`).

## 2. Service inventory

No KV, D1, or R2 bindings (`git grep` of `kv_namespaces|d1_databases|r2_buckets` under `cloud/` was empty). No `*.tf`. No `node-gyp` or `*.node` under `cloud/`.

| Name | Purpose | Runtime | Storage | Providers | Protocol | Auth | Self-host as-is | ARM64 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `@orca-cloud/relay` | Pairs phone and desktop WebSockets. One image is director, cell, or both via `ORCA_RELAY_ROLE` (`cloud/README.md:16-18`, `config.ts:47`) | Node 24, Hono, `ws`. `Dockerfile` `PORT=8080` | Postgres if `DATABASE_URL` set (`config.ts:174`, optional). Tables in `database.ts` (`relay_assignments` :238). SQLite for tests (`README.md:84-86`) | GCP admin JWKS default `https://www.googleapis.com/oauth2/v3/certs` (`config.ts:87`). Issuer/JWKS are configured URLs | WS `/v1/host/control`, `/v1/host/data/:id`, `/v1/connect/:hostId` (`relay-server.ts:779-837`) | JWT via `ORCA_RELAY_JWKS_URL`, audience `orca-relay` (`relay-token-verifier.ts:19-25`, `config.ts:44-45`). Admin: Google JWKS + SA emails (`config.ts:70-87`) | **No.** `EnvSchema` requires public URL, cell URL, issuer, JWKS, signing key ≥32, admin audience, deploy SA, no defaults (`config.ts:40-72`). README :98-100 says only the signing key is required | Pure JS deps. Image pin `node:24.22.2-alpine@sha256:8a32c8cf…` (`Dockerfile:1`); digest arch **unverified**. Scan builds `linux/amd64` (`relay-security-2026-10-21.md:132`). Checksums list Linux arm64; “execution was tested on Linux amd64” (`:158`) |
| `@orca-cloud/relay-ingress` | Stateless front proxy, one hostname per ingress (`ingress-header.ts:1-6`). Listen `::`:8443, health 8081 (`index.ts:46-47`) | Node 24. Same Alpine digest | None | Cert, key, secret mounted (`Dockerfile:2`) | TCP/WS. Header `x-orca-ingress`, skew 120s, secret ≥32 (`ingress-header.ts:8-11`) | Shared secret | **With adaptation** (certs, secret, upstream cell) | Same digest pin. Pure JS |
| `@orca-cloud/relay-edge` | Worker front door. Control in `HostRelay` DO, data in `SpliceRelay`, erasure index in `UserHosts` (`index.ts:1-3`) | Workers, `compatibility_date` 2026-11-01, `nodejs_compat`. `wrangler dev` port 8787 | DO SQLite migrations v1–v3. Hyperdrive Postgres (`localConnectionString` `127.0.0.1:55433`). Tables in `object-store-schema.generated.ts` | Cloudflare DO, Hyperdrive, rate limit ns `1000` (60/60s). Alerts cron `*/5` (`wrangler.alerts.jsonc`) | `/v1/host/control` (`index.ts:202`), `/v1/connect/:id` (`:222`), `/v1/host/data/:id` (`:242`). Admin `/__admin/{assign,export,erase,drain,verify,list-hosts,index-host,erase-user-index}` (`:143`) | Relay JWT audience `orca-relay` (`wrangler.jsonc`). Pre-auth limiter | **No.** Wrangler file “publishes nothing reachable”; deploy config is private (`wrangler.jsonc:2-5`) | Not a host you run. `allowBuilds.workerd: false` (`pnpm-workspace.yaml`). workerd ARM64 **unverified** |
| `@orca-cloud/relay-fence-broker` | Holds the mutation lease used to supersede a relay target and fence a source cell. README: IAM-only (`cloud/README.md:19-21`) | Node 24, Hono, port 8080 (`config.ts:4`). **No Dockerfile here** | GCS lease (`mutation-lease.ts` Bearer from metadata). Terraform dir default `infra/terraform` (`config.ts:21`); **no `.tf` in repo** | GCP metadata (`google-metadata.ts:2`). `terraform`/`gcloud` subprocesses (`fence-operation-runner.ts:39,94`). `requirements.txt` pins certifi + urllib3; no `.py` in the app. Security doc mentions a Python CRC32C fallback (paragraph before “Linux amd64” in `relay-security-2026-10-21.md`) | `GET /healthz`, `POST /v1/supersede-target`, `POST /v1/fence-source` (`app.ts:91-123`). Confirmations `SUPERSEDE_TARGET`, `FENCE_SOURCE` | **No inbound check in `app.ts`.** README “IAM-only” is outside this process. Outbound uses metadata tokens. Requires GCP project, bucket, 3 cell ids, image commit, two SA emails (`config.ts:3-20`) | **No.** Needs metadata server, Terraform not in this repo, private image assembly (`README.md:76-80`) | JS is portable. Doc: provider checksums include Linux arm64; execution tested on amd64 |
| `@orca-cloud/push` | Desktop registers phone tokens; gateway sends APNs and FCM (`README.md:23-25, 32-48`) | Node 24, Hono, same Alpine digest, port 8080 | Postgres `ORCA_PUSH_DATABASE_URL` or SQLite (`README.md:54-55`). `push_challenges/sessions/devices` (`push-schema.ts:7-25`) | APNs HTTP/2; FCM via `google-auth-library` + runtime SA (`README.md:56-59`). Ops doc is private `stablyai/orca-cloud` (`:59`) | `POST /v1/host/challenge`, `/v1/host/session`, `/v1/devices`, `/v1/send`; `GET /health`, `/ready` (`push-server.ts:148-269`) | X25519 `nacl.box` (`host-challenge-store.ts:47-63`). Session 24h (`push-limits.ts:13`). Phones hold no credential (`README.md:34-36`) | **With adaptation.** Needs APNs key trio, FCM project + ADC, and a database | Same digest pin. `tweetnacl` is pure JS |
| `@orca-cloud/connector-wake` | Tells a desktop to poll. Does not ingest Slack/Linear/GitHub | Worker + DO `ConnectorHost`. `wrangler dev` port 8790. “Holds only sockets: never writes storage” (`wrangler.jsonc:11-14`) | None | DO + rate limit ns `1001`. `WAKE_REFUSE_COUNTRIES=CN` (`wrangler.jsonc:19`) | WS `GET /v1/connector/wake` (`index.ts:2,155`). `POST /__admin/wake` | Wake JWT aud `orca-connector-wake` (`wake-messages.ts:11`, `jwt.ts:62-63`). Admin HS256 aud `orca-connector-wake-admin` (`wake-messages.ts:84-86`) | **No.** Deploy config private (`wrangler.jsonc:2-5`) | Cloudflare-hosted |
| `@orca-cloud/cloud-database`, `postgres-schema` | DB access, leader lock, schema apply | Node libs (`pg` / catalog) | Caller DB | None | In-process | n/a | Libraries | Pure JS |

`cloud/dev` is a test runner. `cloud/security` is scan ignores. `cloud/patches` is a picomatch dev patch.

## 3. Contracts

| Package | What it defines | Who implements it | Cloud side in this repo? |
| --- | --- | --- | --- |
| `connector-contract` | Version `1` (`connector-limits.ts:2`). Paths (`connector-endpoints.ts:7-50`): hello, poll, acks, events, replies, actions, slack grants, bots, bot-pages, linear, github, slack, access-requests, links, `/v1/shares`. Webhook routes `/v1/connector/webhooks` and `/webhook-calls` (`webhook-routes.ts:13-16`). Delivery kinds `start`, `send`, `answer`, `cancel`, `trigger`, `webhook_notice`, `pr_event`, `share_*` (`delivery-messages.ts:183-273`). Ack steps `received`/`done` (`:324-327`). Errors include `invalid_token`, `hello_required`, `client_too_old`, `grant_expired` (`connector-endpoints.ts:53-79`) | Desktop `src/main/connector-cloud/**` plus mirror `src/shared/connectors/connector-cloud-paths.ts:1-4`. Mobile has webhook UI only. Cloud implements wake only | **No.** README: hosted connector “is not in this repository” (`cloud/README.md:27-29`). `git grep CONNECTOR_PATHS` hits contract, desktop, and the mirror |
| `push-contract` | Challenge, session, device registration, send, `sessionTtlMs` 24h (`push-limits.ts:13`), proof transcript | `apps/push`. Desktop seal: `host-challenge-envelope.ts:1-3` (X25519; “relay/push share sealed challenges”) | Yes, `apps/push` |
| `relay-contract` | Close codes `4401` `4404` `4408` `4409` `4429` `4503` (`close-codes.ts:1-8`). Phone reason `attach-timeout` (`:15`). Keepalive frames (`control-messages.ts:58-59`). Ingress header, assignment, splice, regions | `apps/relay`, `relay-ingress`, `relay-edge`. Desktop: `src/main/runtime/mobile-cloud-relay/**` (no `src/main/relay/`). Mirrors `src/shared/mobile-relay-close-codes.ts` (`close-codes.ts:11`) | Yes. Terraform and broker image are not |

Wake (in connector-contract, implemented by `connector-wake`): `/v1/connector/wake` (`wake-messages.ts:7`); frames `{"type":"wake"}`, keepalive, keepalive-ack (`:16-20`); close `1009` `4401` `4403` `4409` `4429` (`:53-58`); hello may offer `wakeUrl` (`:41`, `hello-messages.ts:239`).

## 4. Desktop-side expectations

No `src/main/relay/` (0 files). Relay client: `src/main/runtime/mobile-cloud-relay/`. Connector client: `src/main/connector-cloud/` (69 files).

| Expectation | Value | Evidence |
| --- | --- | --- |
| Connector origin | `https://connector.orca.dev`. `ORCA_CONNECTOR_URL` overrides when unpackaged. Comment: `connector.onorca.dev` still serves it | `connector-origin.ts:3-8` |
| Auth API | Packaged default `https://login.onorca.dev`, client id `orca-desktop`, scope `openid profile email offline_access` | `profile-cloud-auth-config.ts:20-22, 64-68` |
| Connector token | `POST` `{api}/v1/desktop/auth/connector-token` (`ORCA_CLOUD_CONNECTOR_TOKEN_URL`). Body `{ machineId }` plus Ed25519 `hostKey` proof when capability `connector.hostKey` is set. Bearer is the Orca **access token**, not the connector token | `profile-cloud-auth-config.ts:98-101`; `connector-token-mint.ts:191-207, 214-216`; `connector-host-key.ts:103-121` (`generateKeyPairSync('ed25519')`) |
| Connector calls | `Authorization: Bearer <connector token>` (5-minute token; `sub`, `mid`). 401 mints once and retries | `connector-endpoints.ts:3-6`; `connector-transport.ts` |
| Hello / poll / ack | Hello carries `contract` (`connector-hello.ts:121`). `POST /v1/connector/poll` (`connector-poll-client.ts:226`). Acks `{v:1, helloRev, acks:[{step:received\|done}]}`. Hold 50s / timeout 70s / max 20 (`connector-limits.ts:8-12`) | same |
| Wake | Hello answer `wake` offer. Socket sends keepalive every 25s; only frame that matters inbound is `{"type":"wake"}` | `connector-wake-socket.ts:1, 142`; `wake-messages.ts:21` |
| Relay director | Packaged `https://relay.onorca.dev` (`ORCA_RELAY_URL`). `POST {director}/v1/assign` with `Authorization: Bearer <relay token>`, body `{ v:1, relayHostId, … }` | `profile-cloud-auth-config.ts:22, 102-103`; `relay-http-client.ts:245-262` |
| Relay token | `{api}/v1/desktop/auth/relay-token` | `profile-cloud-auth-config.ts:95-97` |
| Relay sockets | Client uses `/v1/host/control` (test fixtures use `wss://relay.orca.dev/v1/host/control`) | `src/shared/network/websocket/env-proxy-websocket-agent.test.ts:294` |
| Host key for relay/push | X25519 box, not a signature. “X25519 host keys cannot sign” | `host-challenge-envelope.ts:1-3` |
| Push origin | `https://push.onorca.dev` or `ORCA_PUSH_GATEWAY_URL` | `push-gateway-origin.ts:3-4` |
| JWKS | Desktop does not embed a JWKS. Relay and wake verify with a configured JWKS URL. Default admin JWKS is Google’s | `relay-token-verifier.ts:19`; `config.ts:87` |

The auth service that mints connector and relay tokens is **not in this repo**. `git grep desktop/auth/connector-token` hits only the desktop config and a relay renewal test.

## 5. Connector backend question

**The hypothesis holds.** The service that ingests Slack, Linear, and GitHub events and routes them to desktops is not in this repo. The public pieces are the wire contract, the desktop client, and a wake fanout Worker.

`cloud/README.md:27-29` states it directly. `git grep CONNECTOR_PATHS` finds no server that mounts `/v1/connector/hello|poll|acks|events`. `connector-wake` only upgrades `/v1/connector/wake` and accepts `POST /__admin/wake` (`index.ts:151-155`).

What is missing (not present as code under `cloud/` or elsewhere at this sha):

| Piece | In repo? | What exists instead |
| --- | --- | --- |
| Inbound provider endpoints (Slack/Linear/GitHub webhook URLs, signature check) | No | Contract describes machine-facing webhook routes (`webhook-routes.ts`) and fixtures `webhook-contract.json`. No receiver |
| Provider OAuth (app create, code exchange, token store) | No | Desktop calls `POST /v1/connector/{slack,linear,github}/connect` and `…/connect/redeem` (`bots-cloud-client.ts:234-252`). Schemas are in `connect-messages.ts`. No OAuth client implementation |
| Event normalization into `start`/`send`/`trigger`/`pr_event` | No | Zod schemas only (`delivery-messages.ts`, `github-messages.ts`, `linear-messages.ts`, `slack-*-messages.ts`, `pr-event-messages.ts`) |
| Delivery queue, lease (`leaseMs` 30s), poll hold | No | Limits in `connector-limits.ts:8-24`. Desktop ack client only |
| Account/machine auth that mints the 5-minute connector JWT | No | Desktop posts to `login.onorca.dev` `/v1/desktop/auth/connector-token` |
| The caller of `POST /__admin/wake` | No | Wake Worker verifies an HS256 admin token (`wake-messages.ts:84-86`). Nothing in-repo sends that call |

`connector-wake` is not that service. It forwards a one-frame “poll now” to a socket the desktop already opened.

## 6. Licensing / redistribution

| Item | Finding | Evidence |
| --- | --- | --- |
| Root license | MIT. Copyright (c) 2026 Lovecast Inc. Keep the copyright and permission notice | `LICENSE:1-13` |
| Cloud | “The source is covered by the repository's root MIT license” | `cloud/README.md:11` |
| Per-package `license` field | None. `git grep '"license"'` on `cloud/` and root `package.json` returned no hits | command output |
| README | “Orca is free and open source under the MIT License” | `README.md:338-340` at this sha |
| Trademark clause | **None** in `LICENSE`, `cloud/README.md`, or `.github/CONTRIBUTING.md`. A vendored notice mentions trademark at `docs/site/THIRD_PARTY_NOTICES.md:98`. Plugin policy (`docs/reference/plugin-listing-policy.md:22`) is a store rule, not a fork clause |
| Private deploy repo | `stablyai/orca-cloud` holds Terraform, runbooks, broker image, push ops. Not fetched. Its license is **unverified** | `cloud/README.md:25, 59, 76-80` |
| SignPath | Windows signing credit in root `README.md` “Signed Builds”. Not a source license | |

MIT allows a Studio Saelix fork that keeps the Lovecast notice. It does not grant the Orca or Lovecast names. Whether “Orca” is a registered mark was **not verified**.

## 7. Self-hostability verdict

| Service | Verdict |
| --- | --- |
| `apps/relay` | **Runnable with adaptation.** Public server, Dockerfile, SQLite/Postgres. Blockers: an issuer + JWKS (the login service is absent), admin service-account emails, signing key, and the README/schema mismatch on which env vars have defaults. Production shape in-repo assumes GCP admin JWKS and Cloud Run metadata |
| `apps/relay-ingress` | **Runnable with adaptation.** Small proxy. Needs certs, shared ingress secret, and a cell behind it |
| `apps/relay-edge` | **Not self-hostable as-is.** Cloudflare Worker, Durable Objects, Hyperdrive, rate limits. Local wrangler is dev-only and publishes nothing. Reimplement the front door or run `apps/relay` instead |
| `apps/relay-fence-broker` | **Not runnable as-is.** GCP metadata, GCS lease, Terraform tree not in this repo, no Dockerfile here, no inbound auth in the process |
| `apps/push` | **Runnable with adaptation.** Public server and Dockerfile. Needs Apple APNs key, Google FCM credentials, Postgres or SQLite. Ops doc is in the private repo |
| `apps/connector-wake` | **Not self-hostable as-is** (Cloudflare DO). Also useless alone: something must POST `/__admin/wake` when a delivery exists |
| `packages/connector-contract` | **Contract-only. Must be reimplemented** for any hosted connector |
| `packages/push-contract`, `relay-contract`, `cloud-database`, `postgres-schema` | Libraries. Useful only with a service that imports them |
| Login / token service (`login.onorca.dev`) | **Not in this repo.** Desktop cannot get relay or connector tokens without it or a replacement |
| Connector (`connector.orca.dev`) | **Contract-only. Must be reimplemented** |

## 8. Open questions and risks

1. **`stablyai/orca-cloud` is private.** It pins this sha and holds Terraform, IAM, hostnames, the broker image, and push runbooks (`cloud/README.md:76-80`). Running this directory is not running production.
2. **The connector must be written.** Wake, hello, poll, and ack are specified. Slack/Linear/GitHub ingestion, OAuth, and the delivery queue are not.
3. **The login service is absent.** Relay JWTs and connector tokens come from `login.onorca.dev` (`profile-cloud-auth-config.ts:20, 95-101`). A cell still needs that issuer's JWKS.
4. **README vs `EnvSchema`.** README says only the signing key is required (`cloud/README.md:98-100`). The schema also requires public URL, cell URL, issuer, JWKS, admin audience, and a deploy service account (`config.ts:40-72`). Not executed.
5. **The fence broker has no inbound auth** (`app.ts:91-155`). An open port can call `SUPERSEDE_TARGET`. IAM is assumed to sit in front, and that config is not here.
6. **Two path lists.** `src/shared/connectors/connector-cloud-paths.ts` is a shorter mirror of `connector-endpoints.ts` and can drift. Local `main` is already 11 `cloud/` files behind, including `trigger-messages.ts`.
7. **Image digest architecture is unverified.** Dockerfiles pin one sha256; the security doc builds `linux/amd64` only. The JS dependencies do not block ARM64.
8. **Edge and wake wrangler files are local-only** (`workers_dev: false`, zero Hyperdrive id). The local wake file sets `WAKE_REFUSE_COUNTRIES=CN` (`connector-wake/wrangler.jsonc:19`); the deployed value was not read.
9. **Names and push keys are outside the MIT grant.** Copyright is Lovecast Inc. (`LICENSE:3`). An APNs topic and an FCM project are Apple and Google accounts. Trademark status of Orca was not checked.
