# Self-hosted Orca bot mailbox

Two devices can publish bots under the same display name, queue plain text for one
another while offline, and explicitly continue or stop a conversation. **Controlled,
explicit chained `@` mentions are supported.**
Each hop requires a new structured request. The service never follows links, interprets
mentions, runs commands, or chooses automatic replies. Clients should present incoming
questions for human review by default. Execution and reply policy belong to the client.

## Trust boundary

**v1 trusts the self-hosted operator and is not end-to-end encrypted.** The operator controls the TLS reverse proxy and
the private SQLite volume and can read queued text. Use a dedicated service account
and encrypted local storage. Protect snapshots, backups and WAL files like the database.
Disable request/response tracing, access logs and error capture containing URLs, bodies,
authorization headers, credentials or invitations at every layer. Only the local admin
command prints a newly issued invitation. Transfer it privately. Keep device tokens
in the client credential store.

Run one service process per volume. Each volume initializes an opaque `instanceId` and
`spaceId`. Joining needs no organization ID. HTTP clients cannot select a space or
perform admin operations. A device credential authorizes the device's publications
together. Do not share one credential across independent trust domains.

## Deploy

From `cloud/`, use the Node version in `.node-version` (Node 24 with built-in
`node:sqlite`) and the pinned pnpm. All build and test tools come from this workspace.
The built entry points need only Node.

```sh
pnpm --filter orca-cloud --filter @orca-cloud/bot-mailbox install --frozen-lockfile
pnpm --filter @orca-cloud/bot-mailbox build
export BOT_MAILBOX_DATA_DIR=/var/lib/orca-mailbox
pnpm --filter @orca-cloud/bot-mailbox admin init
pnpm --filter @orca-cloud/bot-mailbox start
```

| Variable | Default | Accepted values |
| --- | --- | --- |
| `BOT_MAILBOX_DATA_DIR` | required | Absolute private persistent directory. Created with mode 0700. POSIX refuses group/other permissions. Set the account ACL on Windows. |
| `BOT_MAILBOX_LISTEN` | `127.0.0.1:8789` | `127.0.0.1:port` or `[::1]:port`, port 1–65535 |
| `BOT_MAILBOX_MAX_HOPS` | 4 | 1–8, fixed at chain creation |
| `BOT_MAILBOX_MAX_VISITS_PER_BOT` | 2 | 1–4, applies to each new delivery |

Terminate HTTPS at a trusted reverse proxy on the same host. Example nginx server
block (supply your own hostname and certificate paths). Keep proxy diagnostics private
and configure upstream rate limits, especially for enrollment: `POST /v1/enroll`
failure counting uses a space-wide shared window, so add per-IP rate limiting at the
proxy (for example nginx `limit_req`) when untrusted callers can reach it.

```nginx
server {
    listen 443 ssl;
    server_name mailbox.example.org;
    ssl_certificate /etc/nginx/tls/fullchain.pem;
    ssl_certificate_key /etc/nginx/tls/privkey.pem;
    access_log off;
    error_log /dev/null;
    client_max_body_size 128k;
    location /v1/ {
        proxy_pass http://127.0.0.1:8789;
        proxy_http_version 1.1;
        proxy_set_header Authorization $http_authorization;
        proxy_buffering off;
        proxy_read_timeout 45s;
    }
}
```

SIGINT and SIGTERM release outstanding polls and close SQLite. Stop the service before
taking a filesystem backup or use a consistent SQLite backup. Restore the entire
volume together. A fresh volume requires re-enrollment.

### Backup and snapshot recovery

- Regular process restarts on the same persistent volume do not affect revocations,
  chain stops, or acknowledgment sequence numbers.
- When restoring from an earlier SQLite snapshot, the default recommendation is to keep
  the reverse proxy offline, initialize a fresh volume (`admin init`), and re-invite,
  re-enroll devices, and republish bots (queued mail is not carried over). Because a
  fresh volume restarts `serverSeq` and `stopSeq`, have clients discard pending old ACKs
  and reset `afterStopSeq` cursors before using it (or reset them automatically on
  `instanceId` change). Before reopening the proxy, clients should also cancel
  outstanding work accepted from the old instance or verify its status independently,
  because the fresh volume cannot deliver stops for prior chains.
- If you must salvage an older snapshot, manual replay cannot guarantee complete parity
  with lost post-snapshot state. Before reopening the reverse proxy, complete all of:
  1. Run `revoke-invite` for every invitation still unused in the snapshot that may
     have been redeemed or revoked after the snapshot.
  2. Re-apply every post-snapshot device `revoke`, and verify and replay any
     post-snapshot publication withdrawal or `allowFrom` tightening; otherwise stale
     active rows re-authorize removed senders. Because the local CLI cannot edit
     publications and `PUT /v1/publications` requires the owning device's token, if
     an owner is unavailable while the proxy is offline, `revoke` that device locally
     before reopening the proxy, then re-enroll and republish it.
  3. Replay every post-snapshot chain stop (including HTTP stops by participants, not
     only local CLI `stop-chain`). Separate out-of-band cancellation is required both
     for participants that joined a restored chain after the snapshot (replayed stops
     only notify participants present in restored deliveries) and for chains returning
     `not_found`; for stopped post-snapshot roots, also discard pending sends on the
     affected clients before reopening the proxy, since the restored database lacks
     their chains and deduplication records.
  4. Have clients discard pre-restore ACKs and reset `afterStopSeq` cursors, because
     `serverSeq` and `stopSeq` rewind to the snapshot point.

  Snapshot salvage is best-effort and bounded: if full post-snapshot history cannot be
  verified, initialize a fresh volume and cancel all old-instance work out-of-band.
- Logical clearing of message subjects and bodies does not erase historical backups or
  old WAL pages.
- v1 keeps the `POST /v1/ack { serverSeq }` contract unchanged; snapshot-rollback epoch
  protection is deferred to a future protocol revision.

## Local administration

Run under the same account with the same data directory. From `cloud/apps/bot-mailbox/`
after building, use `node dist/admin.js` with these arguments.

| Command | Effect |
| --- | --- |
| `init` | Initialize or read the two persistent IDs |
| `invite publish receive send` | Issue a random, single-use 10-minute invitation. Pass any subset of the three grants. Bare `invite` grants only `publish`. |
| `invites` / `revoke-invite <inviteId>` | Inspect metadata or invalidate an unused invitation |
| `devices` / `revoke <deviceId>` | List device metadata or disable a credential and withdraw its publications immediately |
| `stop-chain <rootChainId>` | Stop the whole chain as operator |

The CLI edits SQLite directly. Enrollment stores SHA-256 digests of high-entropy
random invites and per-device tokens. Ten failed redemptions in one 60-second
space-wide window pause enrollment until the next window. Existing devices keep working.

## HTTP v1

Use UTF-8 JSON with `Content-Type: application/json`, maximum request size 128 KiB.
Times are Unix milliseconds. IDs contain 1–128 ASCII letters, digits, underscores or
hyphens. Generate independent random IDs (for example UUIDs). Unknown fields are
rejected. Success is HTTP 200. Errors are `{"error":"code"}`, including invalid
input (400), invalid credentials (401), denied routes (403), invisible records
(404), conflicts (409) and expired references (410).

1. `POST /v1/enroll` with `{invite,deviceName}` returns
   `{deviceId,token,instanceId,spaceId,permissions}` once. Use
   `Authorization: Bearer <token>` for all other calls.
2. `PUT /v1/publications` requires `publish`. Send
   `{generation,publications:[{localBotKey,displayName,description?,allowFrom?}]}`.
   Use the device's current generation plus one, starting at 1. Up to 64 unique keys.
   Names are at most 128 UTF-8 bytes, descriptions 1024. The complete set is replaced
   atomically. An empty set withdraws all. Every replacement issues new publication IDs.
   Read back `{generation,revision,publications}` on success. For an uncertain result,
   check the directory before replacing again. Withdrawal or revocation expires pending
   mail in both directions. Publication-specific grants never transfer to a new ID.
3. `allowFrom` is a list of up to 128 source publication IDs or explicit
   `device:<deviceId>` grants, empty by default. The latter authorize **all current
   and future publications of that device**. Exchange device IDs privately to set up
   two-way replies across rotations. Only use the string `"space"` to accept all
   authorized senders in the space. `GET /v1/directory` returns
   `{instanceId,spaceId,revision,generation,publications}`. Own rows include local
   keys and policy. Peers see reachable rows with `allowedSources` limited to their own
   IDs. Use `publicationId` for addressing and `deviceId` to distinguish names.
   `online` estimates whether the device polled within 60 seconds.
4. `POST /v1/messages` requires `send` and a live, owned source. The live target
   must have `receive` and allow the source. See [wire examples](fixtures/protocol-v1.json)
   and [types](src/types.ts). Send only the fixture's `request` object. Subject is
   at most 512 UTF-8 bytes, body is nonblank plain text up to 16 KiB. No attachments,
   URL fetch fields, RPC, commands or recipient arrays. The receipt contains
   `messageId,spaceId,sourceDeviceId,serverSeq,hop,maxHops,expiresAt`. Retrying the
   same validated content under the same space, source device and message ID returns
   that receipt without enqueueing again. Different content gives 409.
5. `GET /v1/inbox?wait=30&afterStopSeq=0` requires `receive`. Both parameters
   default to zero, wait accepts 0–30 seconds. Returns
   `{directoryRevision,stoppedChains,messages}`. Up to 50 unacknowledged envelopes
   with receipt fields arrive in sequence order. Process cancellations before work.
   Each stop has `{rootChainId,stopSeq,stoppedAt}`. Persist the highest processed
   stop sequence and pass it on the next poll (up to 100 stops per page).
   Disconnect to cancel a poll. Deduplicate and durably accept messages before ACK.
6. `POST /v1/ack` with `{serverSeq}` returns `{status}` only to the recipient.
   Late or repeated ACKs preserve terminal states. `GET /v1/messages/{messageId}`
   returns receipt and status only to sender or receiver. Add `?sourceDeviceId=...`
   when different senders used the same ID and lookup returns 409.

### Chains and cancellation

Start a `question` with a fresh `rootChainId` and no parent (hop 0). Each subsequent
message names a `parentMessageId` in that chain and keeps its `conversationId`.
Only the parent's target publication can continue. Message IDs must be unambiguous
within a chain. The server assigns parent hop plus one, rejects self-loops, and counts
every visit to each target across all branches. A reply (`answer` or `decline`)
also supplies `replyTo` referencing an open question in the chain. Only its original
target may resolve it once, back to its original source. Replies consume the same
limits as questions. Resolution and enqueue commit together.

Participants can `GET /v1/chains/{rootChainId}` for
`{rootChainId,stopped,stoppedAt,stoppedByDeviceId?,maxHops,messageCount,messages}`.
Only directly involved message summaries are visible. The stopper ID is returned
only to that device. Any active participant can `POST /v1/chains/{rootChainId}/stop`
with `{}` repeatedly. This rejects new hops, marks queued mail `chain_stopped`
and signals cancellation through the inbox. Already delivered work requires client
cooperation. Check chain status again before acting after a disconnect.

### Capacity and retention

Per recipient device, 500 queued messages or 4 MiB of UTF-8 subjects plus bodies.
Further delivery returns 429 or 507 respectively without displacing old mail.
Each message expires after 24 hours and can no longer serve as parent or reply target.
Queued content is cleared on ACK, resolution, stop, withdrawal or expiry. Status changes
from `queued` to `acked`, `expired` or `chain_stopped`. Open queued or acknowledged
questions can become `answered` or `declined`. Logical clearing does not erase backups
or historical WAL pages. Retain metadata and deduplication digests for seven days from
the last message of a chain. Startup and minute maintenance prune old chains, drop unreferenced inactive
publications, and remove invitations seven days after expiry. Device identities and
referenced or active publications persist.

## Local verification

From `cloud/` run `pnpm --filter @orca-cloud/bot-mailbox` followed by `build`,
`typecheck`, `lint`, `test` or `demo`. The demo uses temporary SQLite storage,
an ephemeral loopback port and synthetic devices. It substitutes real publication
IDs into the v1 fixture, demonstrates offline delivery, ACK, answer, follow-up,
decline, hop rejection, stop and revocation. No desktop or mobile relay is involved.
