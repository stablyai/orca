# KC-A3: Connector architecture trace (GitHub, with Slack, Composio and MCP as other data points)

Traced at `d29087eba22`. That commit is an ancestor of origin/main `c37a1fb0`, and the 4 commits between them touch none of the connector paths cited here. This was read-only: nothing was run, edited or fetched.

## 0. Headline

Kairo turns the hosted connector off at compile time. `ORCA_HOSTED_CLOUD_CONFIGURED = false` (`src/shared/orca-cloud-policy.ts:6`) makes `getOrcaCloudAuthConfig()` return `{configured:false}` (`src/main/orca-profiles/cloud-auth/profile-cloud-auth-config.ts:47`). Then `createConnectorCloud()` returns `null` (`src/main/connector-cloud/connector-cloud-install.ts:59-61`), and every `withBotsCloudClient(null, …)` call answers `{ok:false, error:'signed_out'}` (`src/main/connector-cloud/bots-cloud-client.ts:329-336`). As a result, **the GitHub, Slack, Linear, webhook and cloud-trigger paths below are dead code in Kairo today.** Only these work: local Google, bundled remote MCP apps, and Composio tools (bring-your-own key), whose events still need the cloud.

The server is **not in this repo**. `cloud/README.md` says: "The hosted service is run by Orca and is not in this repository; Orca talks to it only through this contract". The repo holds the wire contract `cloud/packages/connector-contract/src/*` (~4.5k lines) and the Cloudflare wake worker `cloud/apps/connector-wake/` (wrangler config is local-only, `wrangler.jsonc:3-6`).

## 1. Catalog discovery

| Source | Where | Shape | Listed by |
|---|---|---|---|
| Orca's own connectors (bundled) | `BOT_CONNECTORS` in `src/renderer/src/components/bots/bot-connectors.ts:31-46` | `{id:'slack'\|'discord'\|'google'\|'linear'\|'github'\|'webhooks', label, Icon, available, add:'link'\|'chat'}` | `DIRECT_APPS` with `route:'connector'` (`apps/bot-app-catalog.ts:59-63`) |
| Remote MCP apps (bundled) | `BOT_MCP_APPS`, 19 entries, `src/shared/bots/bot-mcp-apps.ts:118-312` | `BotMcpApp {id,name,line,url,variable?,signIn:'browser'\|'none',category,composio?}` (`:17-28`) | `DIRECT_APPS` `route:'mcp'` (`bot-app-catalog.ts:64-76`) |
| Composio curated (bundled) | `COMPOSIO_CURATED_APPS`, 24 entries, `src/shared/composio/composio-curated-apps.ts:7-32` | `{slug,name,line}` | `curatedComposioApps()` drops slugs that have a direct route (`bot-app-catalog.ts:96-111`), which leaves 16 |
| Composio full catalog (remote) | `ComposioApi.apps()` → `GET https://backend.composio.dev/api/v3.1/toolkits?…` with `x-api-key` (`src/main/composio/composio-api.ts:30,78,141`) | `ComposioAppPage {apps: ComposioApp[], nextCursor}` (`src/shared/composio/composio-apps.ts:22-29,86`) | RPC `bots.composio.apps` |

UI: `AddConnectorDialog` (`src/renderer/src/components/bots/AddConnectorDialog.tsx:18-90`) → `BotAppsCatalog`. GitHub/Linear show as available only after the host's cloud state reads `ready` or `failed` (`bot-connectors.ts:52-62,99-101`). **Unverified at runtime:** with the cloud null, `bots.github.state` returns `signed_out`, which reads as `failed` (`src/renderer/src/lib/bot-github-state.ts:30-40`). `cloudHasIt('failed')` is true, so GitHub probably renders as addable with the face "Needs sign-in / Paused while signed out" (`github/bot-github-card-face.ts:59-60`, `orca-cloud-sign-in.tsx:226-234`), and that sign-in cannot succeed.

## 2. App selection → connect start (GitHub)

| Step | Symbol | Evidence |
|---|---|---|
| Renderer trip start | `connectorTripCalls(hostId,'github').start()` → runtime RPC `bots.connect.start` | `src/renderer/src/lib/bot-connector-host-calls.ts:102-111` |
| Transport | `callRuntimeRpc` → `window.api.runtime.call({method,params})` (preload IPC to the runtime RPC server; a paired remote host goes through `runtimeEnvironments.call`) | `src/renderer/src/runtime/rpc/calls/runtime-rpc-call.ts:34-89` |
| Main handler | `BOT_CONNECT_METHODS['bots.connect.start']` (`permission:'accounts-admin'`) → `withHostCloudClient` → `startConnectorTrip` | `src/main/runtime/rpc/methods/bots-connect.ts:81-94` |
| Trip | `connectConnector()`: binds a loopback on 127.0.0.1 at `/connector/done` with a 32-byte nonce and calls `client.startConnect` → `POST /v1/connector/github/connect`, then opens `authorizeUrl` in the browser | `src/main/connector-cloud/connector-connect.ts:128-191`; `bots-cloud-client.ts:230-254` |
| Return | Browser → `http://127.0.0.1:<port>/connector/done?r=<code>&n=<nonce>`; nonce checked; `redeemConnect` → `POST …/github/connect/redeem {v:1,result}` | `connector-connect.ts:168-191`; `cloud/.../connect-messages.ts:19-22,56-58` |
| No-port fallback | Trip ends on an "Open Orca" page → deep link → RPC `bots.connect.redeem` (only within 10 min of a fallback trip) | `connector-connect.ts:95-112,196-201`; `bots-connect.ts:110-121` |
| Wait/cancel | `bots.connect.wait` / `.cancel` | `bots-connect.ts:95-109` |

## 3. Cloud sign-in (identity to the connector)

| Item | Detail | Evidence |
|---|---|---|
| Account sign-in | Orca desktop OAuth (PKCE, loopback) against `login.onorca.dev`, `client_id 'orca-desktop'`, scope `openid profile email offline_access`; endpoints `/v1/desktop/auth/{authorize,session,refresh,capabilities,profile,org,logout,relay-token,connector-token}`, each overridable by `ORCA_CLOUD_*` env | `profile-cloud-auth-config.ts:27-104`; `cloud-auth/profile-cloud-pkce.ts` |
| Renderer trigger | `useSignInThen` → store `connectCurrentOrcaProfile` | `src/renderer/src/components/bots/orca-cloud-sign-in.tsx:26-37` |
| Session at rest | `<profile dir>/account-session.json.enc`, sealed with the OS secret store; refuses to save when none exists | `cloud-session/profile-cloud-session-store.ts:69`; `profile-cloud-session-sealing.ts:1-12` |
| Connector token | `desktopConnectorTokenMint` → `POST connectorTokenEndpoint` with `Authorization: Bearer <session accessToken>`, body `{machineId, hostKey?}` → `{connectorToken, expiresAt, wakeToken?}` (about 5 min) | `connector-token-mint.ts:121-232`; `cloud/.../connector-endpoints.ts:3-5` |
| Machine proof | Per-install keypair in `<userData>/connector-host-key.json`, proof context `orca-connector-host-proof/v1`, sent only when the capability flag `connector.hostKey` is set | `connector-host-key.ts:1-30`; `connector-token-mint.ts:28,207-224` |
| Calls | `ConnectorAccountTransport.call` adds `Authorization: Bearer <connectorToken>`, `redirect:'error'`, 15 s timeout; a 401 mints a new token and retries once | `connector-transport.ts:45-80`; `connector-cloud-request.ts:161-203` |
| Absent | No account → `SIGNED_OUT` (401 `signed_out`); in Kairo the auth config is unconfigured, so no session can ever exist | `connector-cloud-request.ts:104-110`; `profile-cloud-auth-config.ts:47-49` |
| Terminal refusals | `machine_mismatch`, `desktop_session_required`, `host_key_mismatch`, `recent_sign_in_required` (need a new sign-in); 426 → `client_too_old` | `connector-cloud-request.ts:78-102` |

## 4. Provider authorization (GitHub)

- **GitHub App, hosted by the cloud.** The desktop holds no GitHub client id or secret; a grep for `github.com/login/oauth|Iv1.|Iv23` in `src/main` and `src/shared` finds nothing. `installUrl` ("GitHub's install page for the Orca app, signed for this account") comes from `GET /v1/connector/github/state` (`src/shared/connector-bot-github-contract.ts:39-72`). One shared app; people mention `@orca-bots` (`:8`).
- The cloud runs the OAuth and install inside the browser trip. The redeem returns `identity {userId,name,handle,email?}` and `install: 'installed'|'needs_admin'|'requested'|'none'` (`connect-messages.ts:46-75`). Redirect URI: the cloud's own redirect, which ends on the desktop loopback (`connect-messages.ts:19-22`). **PKCE between desktop and cloud:** none. The nonce and one-time code bind the trip (`connector-connect.ts:143,177`). PKCE toward GitHub happens inside the cloud and is **unverified**.
- **Provider tokens never reach the desktop for GitHub.** The bot's own GitHub work runs through the host's local `gh` sign-in; state adds `gh: 'signed-in'|'signed-out'|'missing'` from `readGhSignIn()` (`connector-bot-github-contract.ts:68-70`; `src/main/runtime/rpc/methods/bots-github.ts:17-29`; `src/main/bots/bot-local-sign-ins.ts:28-34`). Replies and posts *as the app* go through cloud routes (§7).
- Linear differs: the trip can hand back the person's own Linear login, sealed to an X25519 key created per trip (`loginKey`), and the desktop keeps it (`connector-connect.ts:72-93,144`; `bots-connect.ts:77-79` → `keepConnectedLinearLogin`).
- Slack differs again: the owner pastes a Slack app-configuration refresh token (`xoxe-…`) and the desktop forwards it to `POST /v1/connector/slack/grants` ("spent at once and never stored", `cloud/.../slack-grant-messages.ts:3-10`). The cloud then creates a per-bot Slack app (`POST …/bots/<id>/slack/apps` → `{appId, authorizeUrl}`, `slack-bot-messages.ts:6-17`). The Slack bot token stays in the cloud.

## 5. Connection record and storage

| What | Where | Shape | Encrypted |
|---|---|---|---|
| Bot record | `<userData>/orca-data.json` (profile store), domain `bots` | `BotSchema.github: {removedInstallationIds?: string[], ownerUserId?} \| null`; `members[]` with `source:'github'`, `workspaceId:<installationId>` | No; holds no secret (`src/shared/bots/bot-record-schemas.ts:120-125,143-182`; `persistence/loading-store/user-data-path.ts:17-23`; `bot-state/bot-persistence.ts:14-20`) |
| GitHub link (identity ↔ Orca account), installations, default bot | **Cloud only**, read through `GET github/state` | `ConnectorGitHubState` | n/a |
| Install-id cache | In memory, `ConnectorGitHubInstallations`, 10-minute staleness | `{account, ids[], at}` | n/a (`connector-github-installations.ts:12-40`) |
| Host key | `<userData>/connector-host-key.json` | `{privateKey}` | File perms, not sealed (`connector-host-key.ts:19-28`) |
| Turn-end outbox | Owner-only file | turn ends awaiting send | No (`connector-turn-outbox-file.ts:1-21`) |
| Reply outbox | Agent-session journal SQLite (`connectorReplies()`) | `ConnectorReplyJournal` | No (`connector-cloud-install.ts:116`) |

What goes up: the hello pushes every bot as `ConnectorBotSchema {id,name,agent,members,paused,handle?,sharedAppWorkspaces?[{source:'github',workspaceId:<installId>,members:<gh user ids>}]}` plus triggers (`cloud/.../hello-messages.ts` ConnectorBotSchema and ConnectorHelloRequestSchema; built by `connector-places.ts:110-123,181-188`). Everything else (SOUL, memory, tools, chats) stays local.

## 6. Bot-level configuration and permissions

- A bot gets GitHub when `bot.github !== null`. Installations are the account's cloud-visible installs minus `removedInstallationIds` (`connector-places.ts:181-188`). Removing the last org sets `github:null` and drops `source:'github'` members (`github/BotGitHubCard.tsx:97-113`).
- "Who can ask" = `members` per installation, sent as GitHub numeric user ids (`connector-places.ts:112-123`). **Enforced in the cloud** (it routes a mention only to a bot whose workspace row lists the author). Locally, the RPC permission `accounts-admin` gates setup (`bots-github.ts:11-52`).
- Trigger `from` and `fromOwner` are **re-checked locally** in `triggerRunEvent`. Source and kind come from the local rule, never from the delivery (`connector-triggers.ts:79-145`).
- Per-bot default for unaddressed mentions: `PUT /v1/connector/github/default-bot` (`bots-cloud-client.ts:313-321`).

## 7. MCP and tool access

| Path | Mechanism | Evidence |
|---|---|---|
| Orca connector verbs (GitHub/Slack/Linear) | **Not MCP.** The agent calls the `kairo` CLI (e.g. `slack` / `bot reply`) → runtime RPC `connector.act` → `postConnectorAction` → `POST /v1/connector/actions {v:1,botId,verb,ref?,args,conversation?,turnId?,turnFor?}`; verbs `reply,react,read,post,find,check,edit,delete,attach,set,pin,canvas,list,scheduled` | `src/main/runtime/rpc/methods/connector-act.ts:297`; `connector-actions.ts:17-50`; `cloud/.../action-messages.ts:15-33` |
| GitHub as the owner | The host's `gh` CLI | `bot-local-sign-ins.ts` |
| Bundled remote MCP apps | Written to the bot's `<botFolder>/.orca/bot-tools.json`. The agent gets only the loopback **tool relay** (`127.0.0.1` + per-bot token). The relay adds the saved headers or OAuth token. Credentials are sealed per entry in `~/.kairo/bot-tool-credentials/<sha256(folder)>.json`, and saving is refused without an OS keyring. OAuth 2.1 + PKCE + dynamic client registration (RFC 7591/8707/9207/7009) | `bots/bot-tools-path.ts:8`; `tool-relay/bot-tool-relay.ts:1-3`; `bot-tool-credentials.ts:1-3,53-58`; `bot-tool-credential-envelope.ts:65-76`; `tool-oauth/bot-tool-oauth.ts:1-5` |
| Composio | Per-bot Composio user `orca-bot-<botId>` and a Tool Router session MCP URL `https://backend.composio.dev/tool_router/<sid>/mcp`, stored as a bot tool whose credential `source:'composio'` makes the relay inject the owner's key on each call. Key in `~/.kairo/composio-api-key.enc` | `composio-apps.ts:93-105`; `composio-bot-tool.ts:1-50`; `composio-key-store.ts:1-18`; `bot-tool-relay.ts:7-8` |
| Host MCP list | Optional `bot.hostMcpServers` lets a bot use the host's MCP list through the same relay (`src/main/mcp-servers/*`) | `bot-record-schemas.ts:191-193`; `bot-launch-tools.ts:1-30` |

## 8. Subscriptions and inbound events

| Aspect | Behaviour | Evidence |
|---|---|---|
| Session | `PUT /v1/connector/hello` → `{helloRev, features?, webhookTombstones?, wake?}`. Every poll, ack and event carries `helloRev`; a stale one gets 409 `hello_required` | `shared/connectors/connector-cloud-schemas.ts:222-228`; `connector-poll-client.ts:211-266` |
| Transport | **Long poll** `POST /v1/connector/poll {v:1,helloRev,holdMs?}`; server `pollTimeoutMs` 70 s; ≤20 deliveries per poll | `connector-poll-client.ts:226-228`; `cloud/.../connector-limits.ts:11-12` |
| Wake (optional) | WebSocket `GET /v1/connector/wake` (wss, wake token) that only says "poll now"; safety poll 30–240 s; hold ≤5 s | `cloud/.../wake-messages.ts:1-60`; `connector-wake-channel.ts`, `connector-wake-socket.ts`; worker `cloud/apps/connector-wake/src/index.ts:1-4` |
| Envelope | `ConnectorDelivery` discriminated on `kind`: `start, send, answer, cancel, trigger, webhook-notice, pr_event` (the cloud also has share kinds); base `{deliveryId, expiresAt, conversation:{source,externalId}}` | `connector-cloud-schemas.ts:276-351`; `cloud/.../delivery-messages.ts` |
| Poll answer | `{v, serverNow, holdMs, unsettled?[], deliveries[], control?: {stop}\|{pausedForMs}\|{reconnect}}`, read entry by entry | `connector-cloud-schemas.ts:363-399`; `delivery-messages.ts:277-293` |
| Signature | **No per-delivery signature.** Trust rests on TLS + bearer connector token + host-key proof at mint. Webhook caller signatures are checked by the cloud, which strips them from the envelope | `connector-cloud-request.ts:168-178`; `cloud/.../webhook-envelope.ts:4-6` |
| Ack / lease | `POST /v1/connector/acks {v:1,helloRev,acks:[{deliveryId,step:'received'}\|{…,step:'done',result}]}`, ≤100 per request. `received` after the local receipt is written; `done` when settled; first `done` wins. Triggers and pr_events are `done`-only, so a crash makes the cloud resend them. TTL 5 min | `connector-delivery-acks.ts:22-60`; `delivery-messages.ts:313-338`; `connector-limits.ts:17` |
| Ordering | Per conversation: the cloud releases the next delivery after a `received` (`onUnblocked`) | `connector-delivery-acks.ts:44-56` |
| Recovery | The first poll after a hello lists `unsettled`; the machine reconciles from local receipts (`unknown/no_local_record`) | `connector-poll-client.ts:266`; `delivery-messages.ts:287-289,303-304` |
| Outbound | `POST /v1/connector/events` (`ConnectorEvent`: linked, prompt, turn-started/ended, reply, workers, snapshot…), `POST /v1/connector/replies`, both through `ConnectorOutbox` with retries | `connector-cloud-contract.ts:141-206`; `connector-outbox.ts`; `connector-reply-outbox.ts` |

## 9. Automation triggering

1. The hello sends `connectorTriggers()`: rules of enabled bot automations, minus Google ones (checked locally) and minus display `names`, plus `{automationId, botId, graceMinutes, inThread?}` (`connector-triggers.ts:31-58`; `connector-cloud-contract.ts:101-117`).
2. Filter schema: `{id, source:'slack'|'github'|'linear', event, in?, textContains?, label?, run?, subject?, from?, onOwnerMessage?, fromOwner?}`. GitHub has 21 event kinds (`issue_opened … workflow_finished`) (`src/shared/automation-event-triggers.ts:16-41,106-131`). **Matching happens in the cloud**, which sends only matched `trigger` deliveries.
3. On arrival: `runTriggerDelivery` → `triggerRunEvent` re-checks rule ownership and from/owner gates (`connector-triggers.ts:85-165`) → `runtime.runAutomationForEvent`.
4. Dedupe and throttle: dedupe by the event's source key, repeats on one subject folded into the run (`withFoldedEvent`), then missed-run Grace (`src/main/automations/automation-trigger-runs.ts:100,179-186`; `automation-event-triggers.ts:262-283`). A start or send can also carry in-turn automations (`turnAutomations`, `connector-cloud-install.ts:152-157`).
5. `pr_event` goes to `BotPrWaker` (batched; `connector-cloud-install.ts:71-106,164`).

## 10. Disconnect and revoke (GitHub)

| Action | Path | What is left |
|---|---|---|
| Remove from a bot / one org | `updateBot` → `github:null` or append to `removedInstallationIds`; members pruned; the next hello drops the workspace rows | Cloud link and installs untouched (`BotGitHubCard.tsx:97-113`) |
| Unlink a GitHub user | `bots.github.unlink {userId?}` → `DELETE /v1/connector/github/link[?userId=]` | **The GitHub App stays installed** on the orgs (the user must uninstall on GitHub); `gh` sign-in untouched; bot records keep `github` until edited (`GitHubAccountSettings.tsx:106-112`; `bots-cloud-client.ts:295-302`) |
| Sign out / account switch | `cancelConnectorConnectsForAccountChange` aborts trips; the cloud keeps the link | `connector-connect.ts:64-70`; `connector-cloud-install.ts:115` |
| Composio | `disconnect` → `DELETE /connected_accounts/<id>` (own bot only); `removeFromBot` removes the tool but **keeps sign-ins at Composio**; `willDelete` schedules cleanup | `composio-bots.ts:204-258`; `composio-api.ts:330` |
| MCP tool OAuth | Revocation (RFC 7009) in `tool-oauth/bot-tool-oauth-revoke.ts` | — |

## Connector classification

Machine-readable sources: `bot-connectors.ts:31`, `bot-mcp-apps.ts:118`, `composio-curated-apps.ts:7`, `composio-api.ts:141` (remote).

| Class | Count | Members | Deciding evidence |
|---|---|---|---|
| Local/native | 1 bot connector (+ trigger sources) | Google (Gmail, Calendar, Drive, Docs, Contacts); triggers `gmail.new_email`, `calendar.starting_soon` | Owner-supplied OAuth client file, local tokens (`src/main/google/google-connect.ts:1-3,145`; `google-credential-store.ts`); "never sent to Orca Cloud" (`automation-event-triggers.ts:45-47`) |
| Hosted event connector (shared app via Orca Cloud) | 2 | GitHub, Linear | `sharedAppWorkspaces`; `/v1/connector/{github,linear}/*`; `BOT_GITHUB_OFF` on a 404 (`bots-cloud-client.ts:68-81`) |
| Hosted OAuth + per-bot app | 1 | Slack | Config-token grant → cloud creates the bot's own Slack app (`slack-bot-messages.ts:6-17`) |
| Hybrid | 2 | Linear (cloud events + local sealed login); GitHub (cloud events/replies + local `gh` for work) | `connector-connect.ts:72-93`; `connector-bot-github-contract.ts:68-70` |
| Hosted (Orca Cloud) generic | 1 | Webhooks | Hooks live in the cloud (`src/main/webhooks/webhook-cloud-routes.ts`; `connector-webhook-routes.ts:1-3`) |
| Remote MCP (bundled) | 19 | vercel, sentry, datadog, posthog, cloudflare, supabase, neon, netlify, gitlab, context7, atlassian, notion, stripe, clickup, airtable, todoist, zapier, granola, intercom | `bot-mcp-apps.ts:118-312`; 18 browser sign-in, context7 `none` |
| External integration platform | 24 curated (16 shown) + the full remote Composio catalog | outlook, microsoft_teams, notion, jira, hubspot, salesforce, asana, airtable, zendesk, figma, stripe, dropbox, one_drive, confluence, clickup, monday, intercom, zoom, calendly, trello, sentry, box, miro, reddit | `composio-curated-apps.ts:7-32`; BYO key; tools are local, **events need Orca Cloud webhooks** (`composio-events-ingress.ts:1-3`) |
| Unavailable | 1 | Discord (`available:false`; listed in `CONNECTOR_CLOUD_SOURCES`) | `bot-connectors.ts:33`; `connector-cloud-schemas.ts:231` |

Other native integrations exist outside the bot connector catalog: source control and work items in `src/main/{github,gitlab,gitea,bitbucket,azure-devops,jira,linear}`. These are local CLI/API integrations and were not traced.

**Kairo today:** every hosted row above is effectively *unavailable* because of §0.

## Cloud-required surfaces for the GitHub slice

All routes take `Authorization: Bearer <connector token>`. Schemas are in `cloud/packages/connector-contract/src/*`, with machine-side mirrors in `src/shared/connectors/*`.

| # | Endpoint | Request → Response | Schema |
|---|---|---|---|
| A1 | Desktop OAuth: `/v1/desktop/auth/{authorize,session,refresh,capabilities,profile,org,logout}` | PKCE code → session `{accessToken, refresh, capabilities.flags}` | `profile-cloud-auth-config.ts:72-104`; `cloud-session/*` |
| A2 | `POST /v1/desktop/auth/connector-token` | `{machineId, hostKey?}` → `{connectorToken, expiresAt, wakeToken?}` | `connector-token-mint.ts:30-49,187-205` |
| C1 | `PUT /v1/connector/hello` (+ `PUT /bot-pages`) | `ConnectorHelloRequestSchema` → `{helloRev, features[], wake?}` | `hello-messages.ts` |
| C2 | `POST /v1/connector/poll` | `{v,helloRev,holdMs?}` → `ConnectorPollResponseSchema` | `delivery-messages.ts:283-293` |
| C3 | `POST /v1/connector/acks` | `ConnectorAcksRequestSchema` → 204 | `delivery-messages.ts:313-338` |
| C4 | `POST /v1/connector/events`, `/replies`, `/actions` | `ConnectorEvent` / reply / `{v,botId,verb,…}` | `event-messages.ts`, `action-messages.ts` |
| G1 | `GET /v1/connector/github/state` | → `{installUrl, account, accounts?, installations[], defaultBotId}` | `connector-bot-github-contract.ts:39-72` |
| G2 | `POST /github/connect`, `/github/connect/redeem` | `ConnectorConnectStartRequestSchema` → `{authorizeUrl}`; `{v,result}` → `{identity, install}` | `connect-messages.ts:31-75` |
| G3 | `DELETE /github/link[?userId]`, `PUT /github/default-bot`, `GET /github/users?q=` | — | `bots-cloud-client.ts:288-321`; `github-messages.ts:54-70` |
| W1 (opt.) | `GET /v1/connector/wake` (wss) | frames `{"type":"wake"}` etc. | `wake-messages.ts`; `cloud/apps/connector-wake` |
| Server-side, outside the contract | A GitHub App (webhook receiver, installation tokens, comment posting as `@orca-bots`), trigger matcher (`webhook-matcher.ts`, `trigger-messages.ts` are in the repo), delivery queue with TTL/lease/ordering, identity ↔ account link store | **not in repo** |

## Mismatch list (current client vs. a Kairo-operated service)

| # | Mismatch | Evidence | Fix type | Invasiveness |
|---|---|---|---|---|
| 1 | Hosted cloud hard-disabled; the policy comment forbids deriving it from env or settings | `orca-cloud-policy.ts:1-6` (+12 call sites in artifacts, skills, push, relay, auth) | Policy decision, then a flag or provider seam | 1 file for the flag; deciding *scope* (connector only vs. all cloud features) touches about 8 files |
| 2 | Production defaults point at Orca: `login.onorca.dev`, `orca-desktop`, `connector.orca.dev`, `relay.onorca.dev` | `profile-cloud-auth-config.ts:29-31`; `connector-origin.ts:3-8` | Config (env overrides already work in packaged builds over https) | 2 files |
| 3 | Identity is coupled to Orca's desktop OAuth service; the connector token is minted by the *auth* service, not the connector | `connector-token-mint.ts:121-232`; `connector-cloud-install.ts:113` | Kairo must implement A1+A2 (contract-compatible) or add a `mintFor` adapter (e.g. a local key or subscription identity) | Adapter: about 2-3 files; `ConnectorCloudOptions.mintFor` is already the seam (`connector-cloud-options.ts:15`) |
| 4 | Host-key proof format is defined only in client code (`orca-connector-host-proof/v1`) | `connector-host-key.ts:22` | The server must reimplement it; gated by capability `connector.hostKey`, so it can be skipped at first | 0 client files |
| 5 | GitHub App identity is hard-coded: `GITHUB_BOT_MENTION='@orca-bots'`, "Orca app" wording | `connector-bot-github-contract.ts:8` (6 refs) | Constant → value from the cloud state | about 3-6 files; additive contract field |
| 6 | Contract package drift: the in-repo `ConnectorGitHubStateSchema` lacks `accounts`, and documents `links`/`links/preview`/`links/confirm` routes the desktop no longer calls (it uses `connect`/`connect/redeem`, `DELETE link?userId`) | `cloud/.../github-messages.ts:17-48` vs `connector-bot-github-contract.ts:37-72`, `bots-cloud-client.ts:295-302` | Align the contract before building a server from it | 1-2 contract files |
| 7 | Deep-link scheme: the contract says `orca://<source>/link?t=` for the no-loopback fallback; Kairo registers `kairo` | `connect-messages.ts:19-21`; `product-identity.json:10` | Server-side URL choice; desktop handler **unverified** | Server only |
| 8 | Composio events rely on a cloud-hosted webhook URL, so Composio triggers fail even with a valid key | `composio-events-ingress.ts:1-3` | A local or self-hosted ingress, or a Kairo webhook service | Medium: webhooks are a cloud subsystem (`src/main/webhooks/*`, 15 files) |
| 9 | Wake socket is a Cloudflare Durable Object worker; deploy config is private | `cloud/apps/connector-wake/wrangler.jsonc:3-6` | Optional (long poll suffices) | 0 client files |
| 10 | No per-delivery integrity beyond TLS + bearer | §8 | Acceptable for one operator; note it in the threat model | — |
| 11 | UI probably shows GitHub as addable but stuck on "Needs sign-in" while the cloud is null (`failed` counts as available) | `bot-connectors.ts:99-101` | Treat `signed_out` with no auth config as `off` | 1-2 files (**unverified at runtime**) |

**Smallest viable path, my read of the evidence:** keep the wire contract (16 desktop routes plus 2 auth routes). Fix #6, then supply the service plus #1–#3 as configuration and an adapter. The client changes are mostly config and a `mintFor` adapter; the real cost is the server (GitHub App, matcher, queue), which this repo does not contain.
