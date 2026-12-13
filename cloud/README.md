# Topo Relay

The relay that connects the Topo mobile app to a desktop host. Phones and
desktops never talk to each other directly: each opens an outbound WebSocket
to a relay cell, the relay pairs the two sessions, and it splices frames
between them. A director assigns hosts to cells and coordinates migrations;
cells carry the user connections.

This directory is an independent pnpm workspace inside the Topo monorepo. Run
its commands from `cloud/`, not the repository root. The source is covered by
the repository's root [MIT license](../LICENSE).

The [2026-10-21 security review](docs/relay-security-2026-10-21.md) records
dependency/container scans, remaining upstream advisories, CI coverage, and
the validation required before rolling out the updated images and host pins.

## Packages

- `packages/relay-contract`: the wire contract shared by the relay, the
  desktop app, and the mobile app (frame shapes, close codes, admission budgets,
  splice state machine).
- `apps/relay`: the relay server. The same image runs as a director or a cell
  depending on `TOPO_RELAY_ROLE`.
- `apps/relay-fence-broker`: a private, IAM-only service that owns the durable
  mutation lease, the Terraform checkout, and the narrow Compute mutation used
  when a registered target is superseded. The workflow that calls it holds read
  and invoke rights only, never those mutation permissions.
- `apps/push` and `packages/push-contract`: the mobile push gateway that holds
  the APNs key and sends to phones and browsers through APNs, FCM and Web Push,
  and its wire contract. Deployment is self-hosted on Cloudflare Containers,
  configured entirely from this directory — see "Single-owner push gateway" below.
- `apps/topo-cloud`: the self-hosted sign-in service (Next.js on Vercel, Turso) the desktop
  uses in place of Topo Cloud when built with `TOPO_CLOUD_API_URL`. See its README.
- `packages/connector-contract`: the wire contract between Topo and the
  connector service, which receives Slack, Linear and GitHub events for signed-in
  Topos. The hosted service is run by Topo and is not in this repository; Topo
  talks to it only through this contract.

## Mobile push gateway

`apps/push` is a standalone service, independent of the relay. Phones and browsers
never hold a Topo credential for it: the desktop host authenticates with the same
X25519 key it uses for the relay, answering an encrypted challenge to mint a 24 hour
session, then registers each paired phone's native push token (or a paired browser
tab's Web Push subscription, registered over the same `/sessions` tunnel RPC) and
asks the gateway to push. The gateway queues each event as its own notification,
enforces per-host quotas and request limits, and retires a
registration as soon as Apple, Google, or a browser's push service reports the
subscription gone.
Provider push is the only ordinary mobile OS-banner path. The notification
socket is retained only for live dismissal and reconnect tray reconciliation;
it never creates or recovers banners. Desktop notification categories remain
authoritative.
Each delivery is persisted as one notification event. Before deploying an
incompatible queue format, stop all older push gateway revisions and clear only
unpublished push delivery fixtures; no queue preservation or migration is required.
FCM notification messages are inherently collapsible while offline and have a
small concurrent collapse-key budget, so every pending alert is not guaranteed.

Storage follows the relay pattern: Turso (libSQL) in production, SQLite for tests
and local development (PostgreSQL is also supported via `TOPO_PUSH_DATABASE_URL`, for anyone
hosting push next to an existing Postgres instead). Configure it with `TOPO_PUSH_PUBLIC_URL`,
`TOPO_PUSH_TURSO_URL`/`TOPO_PUSH_TURSO_AUTH_TOKEN`, the three APNs variables
(`TOPO_PUSH_APNS_KEY`, `TOPO_PUSH_APNS_KEY_ID`, `TOPO_PUSH_APPLE_TEAM_ID`, all three or none),
optionally `TOPO_PUSH_APNS_TOPIC`, the three VAPID variables for Web Push
(`TOPO_PUSH_VAPID_PUBLIC_KEY`, `TOPO_PUSH_VAPID_PRIVATE_KEY`, `TOPO_PUSH_VAPID_SUBJECT`, all
three or none — generate a pair with `npx web-push generate-vapid-keys`), and optionally
`TOPO_PUSH_FCM_PROJECT_ID` (Android/FCM credentials come from the runtime service account;
omit the project id entirely to run iOS+Web only, which is the default today). See
"Single-owner push gateway" below for deployment.

Logging is aggregate counters only. Tokens, notification titles, notification
bodies, and full host fingerprints never reach a log line.

## Single-owner push gateway (Cloudflare Containers)

`apps/push` deploys as one Cloudflare Container: `src/container-worker.ts` is a thin edge
Worker that forwards every request into a container instance running the same Docker image
`Dockerfile` already builds, unmodified. All deploy configuration lives in this directory,
not in a separate ops repository.

```sh
cd cloud/apps/push
cp wrangler.solo.example.jsonc wrangler.solo.jsonc   # gitignored; set "name" and "image"
docker build -f Dockerfile -t <registry>/topo-push:<tag> ..
docker push <registry>/topo-push:<tag>
wrangler secret put TOPO_PUSH_TURSO_URL --config wrangler.solo.jsonc
wrangler secret put TOPO_PUSH_TURSO_AUTH_TOKEN --config wrangler.solo.jsonc
wrangler secret put TOPO_PUSH_APNS_KEY --config wrangler.solo.jsonc
wrangler secret put TOPO_PUSH_APNS_KEY_ID --config wrangler.solo.jsonc
wrangler secret put TOPO_PUSH_APPLE_TEAM_ID --config wrangler.solo.jsonc
wrangler secret put TOPO_PUSH_VAPID_PUBLIC_KEY --config wrangler.solo.jsonc
wrangler secret put TOPO_PUSH_VAPID_PRIVATE_KEY --config wrangler.solo.jsonc
wrangler secret put TOPO_PUSH_VAPID_SUBJECT --config wrangler.solo.jsonc
pnpm solo:deploy
```

Build the desktop with `TOPO_PUSH_GATEWAY_URL=https://<name>.<account>.workers.dev` (or a
custom route such as `push.topolabs.app` attached to the Worker from the Cloudflare
dashboard) to use it.

The Containers product and the `@cloudflare/containers` SDK usage in
`src/container-worker.ts` have not been exercised against a live account from this
repository's CI — validate with `pnpm solo:dev` / `wrangler dev` against a real Cloudflare
account before the first production deploy.

## Deployment configuration

The relay runtime and wire contracts are public. Production and staging Terraform,
backend configuration, operator tools, runbooks, broker image assembly, and deployment
workflows live in the private `brandonhsz/topo-cloud` repository. That repository pins
an immutable public source revision and combines it with its deployment configuration.

`Cloud Verify` here builds and tests public runtime code, audits dependencies, scans
relay and push images, and checks for secrets without cloud credentials. Private CI
also validates Terraform, scans the SQL proxy and broker, and runs deployment contracts.

## Single-owner relay (Cloudflare Workers Free)

`apps/relay-edge/src/solo` runs the whole relay as one Worker: the edge's Durable
Objects carry the sockets and credentials (SQLite, no Postgres), and the same
Worker answers the director's `/v1/assign` and `/v1/resolve`. Desktops get relay
tokens by proving their E2EE host key (`/v1/host/challenge`, `/v1/host/session`,
the push gateway's challenge), with no Topo Cloud account; only the
`relayHostId`s in `SOLO_ALLOWED_HOST_IDS` are served.

```sh
cd cloud/apps/relay-edge
cp wrangler.solo.example.jsonc wrangler.solo.jsonc        # gitignored; set "name"
pnpm solo:host-id "<Topo userData>/topo-e2ee-keypair.json"
pnpm solo:keys --host <relayHostId>                       # gitignored secrets
pnpm exec wrangler deploy --config wrangler.solo.jsonc
pnpm exec wrangler secret bulk .solo-secrets.json --config wrangler.solo.jsonc
pnpm solo:e2e                                             # local workerd check
```

Build the desktop with `TOPO_SOLO_RELAY_URL=https://<name>.<account>.workers.dev`
to use it. Such a build runs `auto`: a desktop signed in to Topo Cloud with
`relay.use` gets its relay token from Topo Cloud, any other desktop proves its
host key. At runtime `TOPO_RELAY_URL` and `TOPO_RELAY_AUTH=auto|host-key|cloud-session`
override the build. To add a host-key desktop without rewriting the secret, add its
id to the plain var `SOLO_ADDED_HOST_IDS` (comma-separated) and deploy.

Topo Cloud tokens: set `TOPO_RELAY_SIGNING_KEY` (P-256 PKCS#8 PEM) on Topo Cloud,
then give the Worker its public set and issuer as plain vars:
`RELAY_CLOUD_JWKS` (the JSON from `GET <topo-cloud>/v1/relay/jwks`) and
`RELAY_CLOUD_ISSUER=topo-cloud-relay`. Those tokens skip the host allowlist; Topo
Cloud binds each `relayHostId` to the first account that asks for it.

## Local development

```sh
cd cloud
pnpm install
pnpm build
pnpm test
```

`pnpm test` runs the SQLite-backed suites. Tests that need PostgreSQL run only
when `TOPO_RELAY_TEST_POSTGRES_URL` points at a disposable PostgreSQL 16 or 17
database, for example:

```sh
docker run --rm -d --name topo-relay-pg -e POSTGRES_HOST_AUTH_METHOD=trust \
  -e POSTGRES_DB=topo_relay_test -p 55440:5432 postgres:16-alpine
TOPO_RELAY_TEST_POSTGRES_URL=postgres://postgres@127.0.0.1:55440/topo_relay_test \
  pnpm --filter @topo-cloud/relay test
docker rm -f topo-relay-pg
```

Configuration is read from environment variables validated in
`apps/relay/src/config.ts`. `TOPO_RELAY_ASSIGNMENT_SIGNING_KEY` (at least 32
bytes) is the only required value; everything else has a local default.
