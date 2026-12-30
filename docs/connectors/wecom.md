# WeCom (企业微信) Connector

Design for connecting an Orca bot to a WeCom 智能机器人 (AI bot) over the WeCom long connection (WebSocket). The connector core (contract, host, RPC methods, fake server and tests) is implemented locally and not yet committed; the desktop card, CLI command, automations and user documentation in the file lists below are still to do.

In one line: WeCom is a **local connector** in the shape of the Feishu/Lark and Telegram connectors. The host process (Electron main, or `orcad` on a paired server) opens one outbound WebSocket per WeCom bot, and chat messages go straight between the host and WeCom. No public callback URL, no Orca Cloud, no relay.

## Why the long connection

WeCom's AI bot has two API modes and only one can be on at a time:

| Mode                        | Needs                                                     | Encryption                                                         |
| --------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------ |
| Callback URL (webhook)      | A public HTTPS URL                                        | Token + AES                                                        |
| Long connection (WebSocket) | Only outbound access to `wss://openws.work.weixin.qq.com` | None on the socket; the Secret is sent once in the subscribe frame |

The owner's network blocks tooling that needs inbound reachability, so the connector uses the long connection only. It does not support the webhook mode.

Sources for the protocol:

- WeCom developer document 101463, "智能机器人长连接" (subscribe frame, callback frame, media decryption, one connection per bot).
- `@wecom/aibot-node-sdk` 1.0.7 (MIT), read from its published type declarations: frame envelope, commands, stream body.
- The local CodeBuddy guide `wecom-bot-setup.md` (heartbeat interval, reply and stream time limits, async fallback).

The reply, stream and heartbeat sections of the WeCom page could not be read on this machine (the page text stops after the media section), so every time limit below comes from the CodeBuddy guide and must be confirmed against WeCom before it is relied on. See [Open risks](#8-open-risks-and-questions-for-the-owner).

## 1. Files to add and change

The transport follows Feishu/Lark (`src/main/lark/lark-ws-client.ts`, `lark-ws-manager.ts`, `lark-host-service.ts`) because it is the existing connector that keeps a WebSocket open. Pairing, credentials, the bridge, the CLI and the automation rule follow Telegram (`src/main/telegram/`, `src/cli/telegram/`), as the task asks. Both reuse the same generic helpers, so most of the wiring is one new line beside the Telegram and Lark ones.

### New files

| File                                                                                                                                       | Purpose                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/connector-bot-wecom-contract.ts`                                                                                               | Frame types, error codes, `BOT_WECOM_OFF`, RPC result types, default socket URL.                                                                                  |
| `src/shared/connector-bot-wecom-contract.test.ts`                                                                                          | Frame codec cases (see testing plan).                                                                                                                             |
| `src/main/wecom/wecom-ws-client.ts`                                                                                                        | One socket: connect, subscribe, 30 s ping with pong watchdog, reconnect with backoff, JSON frame I/O. Modelled on `lark-ws-client.ts` without the protobuf layer. |
| `src/main/wecom/wecom-frames.ts`                                                                                                           | Encode and decode `aibot_*` frames; validates `cmd`, `req_id`, `errcode`.                                                                                         |
| `src/main/wecom/wecom-ws-manager.ts`                                                                                                       | One client per WeCom bot, connection state and history per bot, restarts after a failure. Modelled on `lark-ws-manager.ts`.                                       |
| `src/main/wecom/wecom-credential-store.ts`                                                                                                 | Sealed credential file `~/.orca/wecom/bots.enc` holding each bot's Secret, like `telegram-credential-store.ts`.                                                   |
| `src/main/wecom/wecom-state-store.ts`                                                                                                      | `wecom-state.json`: seen `msgid`s, places, owner pairing.                                                                                                         |
| `src/main/wecom/wecom-state-codec.ts`                                                                                                      | Read and write the state file with a version.                                                                                                                     |
| `src/main/wecom/wecom-switch.ts`                                                                                                           | On/off switch, on by default whether or not the host is signed in to Orca Cloud; env `ORCA_WECOM_CONNECTOR=0`.                                                    |
| `src/main/wecom/wecom-host-service-types.ts`                                                                                               | `WeComHostServiceDeps` and the per-bot runtime state type.                                                                                                        |
| `src/main/wecom/wecom-host-service.ts`                                                                                                     | Owns the credential store, state store, manager, router and bridge; connect, disconnect, forget, status. Modelled on `lark-host-service.ts`.                      |
| `src/main/wecom/wecom-host-install.ts`                                                                                                     | `installWecomHost` over `installLocalConnectorHost`, and registers the chat actions.                                                                              |
| `src/main/wecom/wecom-router.ts`                                                                                                           | Inbound `aibot_msg_callback` to a routed event: dedupe, who can ask, owner pairing, mention handling, notices.                                                    |
| `src/main/wecom/wecom-bridge.ts`                                                                                                           | Turns routed events into conversation events on the external conversation seam, and agent output into WeCom frames. Modelled on `telegram-bridge.ts`.             |
| `src/main/wecom/wecom-stream-reply.ts`                                                                                                     | The 5-second first reply, stream ids, full-replacement content, the cut-over to async send.                                                                       |
| `src/main/wecom/wecom-bridge-delivery.ts`                                                                                                  | Sends text, notices and files for one bot.                                                                                                                        |
| `src/main/wecom/wecom-setup-service.ts`                                                                                                    | Connect with Bot ID and Secret: verify by subscribing, save, link to the bot. Disconnect.                                                                         |
| `src/main/wecom/wecom-message-triggers.ts`                                                                                                 | `wecom.message` automation runs for group messages, like `lark-message-triggers.ts`.                                                                              |
| `src/main/wecom/wecom-people-directory.ts`                                                                                                 | People and groups the bot has seen, for Who can ask and `orca wecom find`.                                                                                        |
| `src/main/wecom/wecom-diagnostics.ts`                                                                                                      | Diagnostics export with an allowlist; never the Secret, Bot ID, user ids or message text.                                                                         |
| `src/main/wecom/wecom-outbound-files.ts`                                                                                                   | Three-step chunked upload of a workspace picture or file over the connected socket.                                                                               |
| `src/main/wecom/wecom-actions.ts`                                                                                                          | `find` and `post` chat actions for the shared chat-app CLI engine.                                                                                                |
| `src/main/wecom/wecom-message-triggers.test.ts`, `wecom-ws-client.test.ts`, `wecom-credential-store.test.ts`, `wecom-stream-reply.test.ts` | The tests named in the testing plan.                                                                                                                              |
| `src/main/wecom/__tests__/fake-wecom-server.ts`                                                                                            | In-process fake WeCom long-connection server.                                                                                                                     |
| `src/main/runtime/rpc/methods/bots/connectors/bots-wecom.ts`                                                                               | `bots.wecom.*` RPC methods over `createLocalConnectorRpc`.                                                                                                        |
| `src/cli/specs/wecom.ts`                                                                                                                   | `orca wecom find` and `orca wecom post` specs through `buildChatAppCommandSpecs`.                                                                                 |
| `src/cli/wecom/wecom.ts`                                                                                                                   | Handlers through `createChatAppHandlers`.                                                                                                                         |
| `src/renderer/src/lib/bot-wecom-calls.ts`, `bot-wecom-state.ts`                                                                            | RPC calls and per-host state for the card.                                                                                                                        |
| `src/renderer/src/components/bots/wecom/BotWeComCard.tsx`, `BotWeComSetupDialog.tsx`, `bot-wecom-card-face.ts`                             | Connector card and the Bot ID and Secret dialog.                                                                                                                  |
| `src/renderer/src/components/icons/WeComIcon.tsx`                                                                                          | Connector icon.                                                                                                                                                   |
| `docs/connectors/wecom.md`                                                                                                                 | This document, later the user guide section.                                                                                                                      |

About 38 new files, of which 5 are tests.

### Files to change

| File                                                                                                                                                                                                     | Change                                                                                                                          |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/bots/core/bot-record-schemas.ts`                                                                                                                                                             | `BotWeComBotSchema`, `BotWeComLink`, `Bot.wecomBots`.                                                                           |
| `src/shared/bot-types.ts`                                                                                                                                                                                | Re-export the schema and type; `botWeComBots(bot)`; add `wecomBots` to `BOT_WAKE_CONNECTION_FIELDS` and `botHasWakeConnection`. |
| `src/shared/bots/connectors/bot-connector-entries.ts`                                                                                                                                                    | `{ kind: 'wecom' }` entry, `wecomNeedsOwner`, the list loop.                                                                    |
| `src/shared/connectors/chat-app-registry.ts`                                                                                                                                                             | `'wecom'` in `CHAT_APP_SOURCES`, `LOCAL_CHAT_APP_SOURCES`, `CHAT_APPS` (verbs `find`, `post`), `botConnectedChatApps`.          |
| `src/shared/connectors/external-conversation-link.ts`                                                                                                                                                    | `'wecom'` in `CONNECTOR_SOURCES`, name `WeCom`, local-source check.                                                             |
| `src/shared/automation-event-triggers.ts`                                                                                                                                                                | `wecom: ['message']`, `LocalChatEventSource`, `isLocalChatTrigger`.                                                             |
| `src/shared/rpc-contract/automation-bot-params.ts`                                                                                                                                                       | The `wecom.message` rule schema.                                                                                                |
| `src/shared/rpc-contract/bots-lifecycle-params.ts`, `bots-params.ts`                                                                                                                                     | `wecomBots` in the save schema; keep members whose app is still linked.                                                         |
| `src/shared/rpc-contract/bots-connector-setup-params.ts`                                                                                                                                                 | Parameter schemas for the `bots.wecom.*` methods.                                                                               |
| `src/shared/rpc-contract/connectors/connector-rpc-results.ts`, `rpc-result-by-method.ts`                                                                                                                 | Result types for the new methods.                                                                                               |
| `src/shared/bot-event-sources.ts`                                                                                                                                                                        | `wecom` as an event source of a bot.                                                                                            |
| `src/shared/automations/automation-chat-row.ts`, `automation-run-message.ts`, `automation-run-row-copy.ts`, `automation-run-row-words.ts`, `automation-runtime-capabilities.ts`                          | `wecom.message` rows and the capability `automations.wecom-messages.v1`.                                                        |
| `src/shared/bot-link-owners.ts`, `bots/access/bot-access-reach.ts`, `bots/sharing/bot-share-rpc-methods.ts`                                                                                              | Owner carry-over on save, `reachWeCom`, `bots.wecom.state` in the shared list.                                                  |
| `src/shared/secure-storage/integration-credential-errors.ts`                                                                                                                                             | `'WeCom'` credential service name.                                                                                              |
| `src/shared/orca-profiles/orca-cloud-capabilities.ts`                                                                                                                                                    | Optional `bots.wecomConnector` flag so Orca Cloud can switch it off without a release.                                          |
| `src/main/connector-cloud/connector-host-install.ts`                                                                                                                                                     | Call `installWecomHost` and set `runtime.parts.bots.wecomHost`; shared `messageTriggers`.                                       |
| `src/main/runtime/agent-session/runtime-bots-part.ts`                                                                                                                                                    | `wecomHost` and `wecomHostLifecycle` fields.                                                                                    |
| `src/main/runtime/agent-session/bots/bot-removal.ts`                                                                                                                                                     | `forgetBot` when a bot is removed.                                                                                              |
| `src/main/core-desktop/bot-subsystems-demand.ts`                                                                                                                                                         | Start the bot subsystems when a `wecom` state folder exists.                                                                    |
| `src/main/external-conversations/external-conversations-install.ts`, `connector-replies-filled.ts`, `external-conversation-place.ts`, `local-connector-post-redaction` and neighbours                    | Pass `wecomHost` wherever `telegramHost` is passed today.                                                                       |
| `src/main/local-connectors/outbound-files.ts`, `post-to-owner.ts`, `disconnect-replies.ts`, `message-trigger-refs.ts`, `admission.ts`                                                                    | Add the WeCom host to each list of local hosts.                                                                                 |
| `src/main/automations/automation-event-prompt.ts`                                                                                                                                                        | `wecom: 'WeCom'`.                                                                                                               |
| `src/main/bots/team-share/bot-share-connector-views.ts`, `bot-share-scoped-view.ts`, `teammate-call-admission.ts`                                                                                        | Filtered view of the WeCom card for a teammate.                                                                                 |
| `src/main/runtime/rpc/methods/bot-rpc-methods.ts`                                                                                                                                                        | Register `BOT_WECOM_METHODS`.                                                                                                   |
| `src/main/runtime/rpc/callers/declared-rpc-callers.generated.ts`, `src/shared/rpc-contract/rpc-params-catalog.generated.ts`                                                                              | Regenerated by `pnpm generate:rpc-params-catalog`.                                                                              |
| `src/cli/specs/index.ts`, `src/cli/bots/bot-handler-groups.ts`                                                                                                                                           | Register the `wecom` command and handler group.                                                                                 |
| `src/cli/automations/automation-trigger-options.ts`, `automation-event-words.ts`, `automation-event-trigger-spec.ts`                                                                                     | `wecom.message` in `trigger-options` and the rule words.                                                                        |
| `src/cli/bots/bot-reply-format.ts`, `src/cli/specs/bot-post.ts`                                                                                                                                          | Name WeCom in the refusal and help text.                                                                                        |
| `src/cli/skills/guides/orca-cli/references/automations.md`, `bots.md`, `bot-import.md`, `src/cli/skills/bundled-skill-guides.ts`                                                                         | Agent guides; regenerate with `pnpm generate:bundled-skill-guides`.                                                             |
| `src/renderer/src/lib/bot-connector-host-calls.ts`                                                                                                                                                       | `botWeComCalls`.                                                                                                                |
| `src/renderer/src/components/bots/connectors/bot-connectors.ts`, `bot-connector-entries.ts`, `bot-connector-status.ts`, `bot-connector-descriptions.ts`, `ConnectorSetupDialogs.tsx`                     | Add connector row, card face, status, setup dialog.                                                                             |
| `src/renderer/src/components/settings/bots/BotConnectorsSection.tsx`, `bot-settings-connector-summary.ts`, `src/renderer/src/components/bots/access/BotWhoCanAskPage.tsx`                                | Card in settings and Who can ask.                                                                                               |
| `src/renderer/src/components/bots/automations/bot-automation-event-places.ts`, `bots/apps/BotAppBrandLogo.tsx`, `chats/BotChatOriginIcon.tsx`, `native-chat/NativeChatConnectorAskerTag.tsx`             | Automation places, origin icon.                                                                                                 |
| `src/renderer/src/i18n/en-runtime-required.json`, `src/renderer/src/i18n/locales/*.json` (11 files)                                                                                                      | UI strings.                                                                                                                     |
| `src/shared/plugins/languages/protected-copy-keys.json`                                                                                                                                                  | Protected copy keys.                                                                                                            |
| `mobile/src/bots/core/host-bots-operations.ts`, `connectors/connector-entry-rows.tsx`, `connectors/phone-connector-needs.ts`, `connectors/MobileConnectorSourceIcon.tsx`, `connectors/connector-link.ts` | Connector list on the phone.                                                                                                    |
| `mobile/src/i18n/en-runtime-required.json`, `mobile/src/i18n/locales/*.json` (12 files)                                                                                                                  | Phone strings.                                                                                                                  |
| `docs/site/content/docs/bots/connectors.mdx`, `bots/index.mdx`                                                                                                                                           | User docs.                                                                                                                      |

About 62 changed files, 23 of which only gain locale strings.

## 2. Pairing without Orca Cloud

Telegram's QR code is not reusable. It is Telegram Managed Bots pairing: Orca Cloud creates the bot and hands over the token once (`telegram-pairing-client.ts`). WeCom has no QR flow for AI bots either; the Bot ID and Secret are copied from the WeCom admin console, and the Feishu/Lark QR flow is Lark's own OAuth, which WeCom does not offer.

So pairing is manual:

1. In the WeCom admin console the owner opens the AI bot, turns on **API 模式** and picks **长连接**, then copies the **Bot ID** and **Secret**.
2. In Orca: **Connectors → Add → WeCom**. The dialog has two fields, Bot ID and Secret.
3. The renderer calls `bots.wecom.connect` with the bot and the two values. The secret goes over the existing local runtime RPC; it is never logged, and it is not kept in renderer state after the call.
4. The host opens a socket, sends `aibot_subscribe` with the Bot ID and Secret, and waits for `errcode: 0`. The socket is the probe: nothing is saved until WeCom accepted the subscribe, and saving the same Secret again keeps the live socket.
   - Success: the Secret is sealed into `~/.orca/wecom/bots.enc`, `wecomBots` gets a link on the bot record, the socket stays open and the card shows **Connected**.
   - A non-zero `errcode`: nothing is saved and the card shows **Bot ID or Secret refused**, with the `errmsg` text.
   - The socket cannot be opened: nothing is saved, and the card says WeCom could not be reached.
5. The same dialog's **Reconnect** replaces the Secret for an existing link when it was regenerated in the console. A refused replacement restores the previous Secret and its connection; if saving the bot-record link fails, the new credential and socket are rolled back (to the previous installation when there was one).
6. `bots.wecom.connect`, `retry` and `disconnect` calls for one Bot ID are serialized, so two overlapping setups cannot both claim it. A bot record holds at most `BOT_MAX_CONNECTOR_WORKSPACES` WeCom links; the ninth is refused before the socket opens and again as the record edit is made, because the record schema would otherwise drop every link on the next load. Teammates may connect a new link for the shared bot, but their `bots.wecom.state`, `connect` and `retry` answers never carry its pairing code. A workspace teammate's `connect` re-checks full access at the save point and closes the opened socket if access ended during the subscribe.

The owner pairs with a code, as Feishu/Lark does and as the two earlier WeCom pull requests (#68701, #70945) proposed: while the bot has no owner, its state shows a six-digit code and the owner sends `pair <code>` to the bot in a **direct message**. The first message a stranger happens to send can never make them the owner. Until someone pairs, the bot answers nobody. The code lasts an hour, at most three are minted per hour, and it accepts at most ten guesses, five per sender. The owner is recorded on the link and is the only one who can ask until more people are added under **Who can ask**. A group message never pairs.

Because each WeCom bot allows one live connection, a second subscribe with the same Bot ID removes the first. The card must say so when a second Orca host (for example a desktop app and a `orca serve` on a server) links the same Bot ID: the older host receives `disconnected_event` and shows **Connected from another Orca** instead of silently reconnecting. See risk 2.

## 3. Message flow

### Inbound

```
WeCom user
  → WeCom servers
  → aibot_msg_callback frame on the open socket
  → WeComWsClient (frame decoded, req_id kept)
  → WeComRouter  (dedupe on msgid; who can ask; owner pairing code)
  → WeComBridge  (conversation event on the external conversation seam)
  → Orca agent turn
```

- The frame's `body` has `msgid`, `aibotid`, `chattype` (`single` or `group`), `chatid` (groups only), `from.userid`, `msgtype` and the typed content.
- `msgid` is the dedupe key; a repeat is dropped. The seen set lives in the state store so a reconnect does not replay a message.
- `from.userid` is the person's id. It is readable only when the bot's creator is a company super administrator; otherwise it is an encrypted id. Either way it is stable per person for this bot, which is all Who can ask needs.
- `chattype: 'group'`: WeCom delivers a group message to the bot only when it @mentions it, so every group callback that arrives is for the bot; the same as Telegram without a reply chain, since WeCom has no reply threads. The text is not parsed for the mention: an `@` typed inside a message changes nothing, and the agent reads the message as written.
- A frame with `compat_info` is not a person's message (it comes from WeCom's assistant or a channel). It is ignored in the first version.
- `aibot_event_callback` (welcome and template card taps) is not handled in the first version.

### Outbound: the first reply within 5 seconds

WeCom closes a callback if the bot has not replied within 5 seconds. An agent turn often takes longer, so the connector answers at once with a stream placeholder:

| Time since the callback    | What the connector sends                                                                                                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| At once (target under 1 s) | `aibot_respond_msg` echoing the callback's `req_id`, `msgtype: 'stream'`, a new `stream.id`, `content` set to a short holding line, `finish: false`.                                  |
| As the agent writes        | The same `stream.id`, `content` set to the **whole** text so far (each frame replaces the bubble, it does not append), `finish: false`. Frames are throttled to about one per second. |
| A paragraph is complete    | `finish: true` on the current stream; the next paragraph starts a new `stream.id`, so one turn shows as several bubbles.                                                              |
| The turn ends              | The last stream gets `finish: true`.                                                                                                                                                  |
| The agent produces nothing | One stream with a short "I had nothing to say" line and `finish: true`.                                                                                                               |

- Replies use the callback's `req_id`, so all frames of one turn quote that one callback.
- The socket is shared by every callback, so frames for different `req_id`s interleave; the stream id keeps bubbles apart.
- A frame's `content` may be at most 20480 bytes of UTF-8 (from the SDK types). Longer text is split across several streams.
- Progress coalesces behind an in-flight frame: only the newest update is sent after the throttle interval, and a failed background send closes that stream so later text takes the proactive path.
- Multipart progress is keyed by answer identity, so two answers in the same conversation never share a sent-part counter. A wake received during a drain causes another journal read, and queued words are drained before files are uploaded.
- User-visible reply lines (pairing confirmation, recovery and unsupported notices) are resolved from literal intent-named localization IDs in the host's UI language, with their English defaults synchronized into `en.json`; a headless host sends the English fallback.

### The 6-minute limit and the async fallback

A stream may last 6 minutes from its first frame. The connector stops streaming at **5 minutes**, leaving one minute of margin:

1. At 5 minutes the open stream is sent with `finish: true` and a closing line such as "Still working; the result follows in a new message."
2. Later output is sent with `aibot_send_msg` (a proactive push to the same `chatid`, or to the user for a direct message), which WeCom accepts for 24 hours after the conversation. Those messages are plain Markdown, not streams.
3. If the stream itself is refused earlier because the limit passed, the same fallback is used.

`aibot_send_msg` needs a target. A group is addressed by `chatid`; a direct message by `chattype: 'single'` and the user's id. The first callback that starts a conversation records both in the state store.

### Stream off

The connector has no stream toggle of its own in the first version. The first frame is always sent, for the 5-second rule. It is `<think></think>` (document 62157), so WeCom shows its native folded thinking state at once. Each stream keeps exactly one `<think>` block: activity reported by the external-conversation seam goes inside it (already redacted and clipped), and the final frame is that one block followed by the answer. A long answer owns the whole frame instead of losing its tail, and proactive `aibot_send_msg` messages never carry think tags.

Orca's seam exposes redacted tool-activity lines and plan steps, not the agent's raw reasoning text, so the folded area shows that progress rather than chain-of-thought.

### Keepalive and reconnect

- A `ping` frame every 30 seconds; the server answers with `errcode: 0`. Two missed answers in a row end the socket and start a reconnect.
- Reconnects back off exponentially, with a 60-second maximum delay, as Lark does today.
- A subscribe with a bad Secret (`errcode` non-zero) is not retried in a loop; the card shows the failure and **Retry** sends a new subscribe.
- `disconnected_event` means another connection took over the bot. The connector stops and reports it (see section 2).
- A lost socket publishes `reconnecting` before the next handshake, so a host whose handshakes keep failing is not reported as connected. Shutdown awaits the final state-file write.

## 4. Message types

Supported first:

| Direction | Type                          | Behaviour                                                                                 |
| --------- | ----------------------------- | ----------------------------------------------------------------------------------------- |
| Inbound   | `text`, `chattype: 'single'`  | A direct message starts or continues a conversation.                                      |
| Inbound   | `text`, `chattype: 'group'`   | Only with an @mention of the bot.                                                         |
| Inbound   | `voice`                       | WeCom already turns it into text in `voice.content`, so it is handled as text.            |
| Inbound   | `image`, `file`, `video`      | Decrypts and hands the media to the agent through the shared inbound-attachment pipeline. |
| Inbound   | `mixed`                       | Its text parts become the user message; its media items take the same attachment path.    |
| Inbound   | `quote` (any documented kind) | Quoted words are kept as context; quoted media take the attachment path.                  |
| Outbound  | Stream text (Markdown)        | All agent text.                                                                           |
| Outbound  | `image`, `file`               | Workspace pictures and files through the shared local file sender.                        |

Outbound media uses documents 101837/101838: `aibot_upload_media_init` (kind, filename, size, chunk count, md5), 512 KB `aibot_upload_media_chunk` frames with base64 data and `aibot_upload_media_finish` return a `media_id`, which `aibot_send_msg` names in `msgtype: 'image'` or `'file'`. The shared local file sender caps WeCom files at 20 MB and pictures at 10 MB, keeps a plain basename, and reports a refused upload rather than claiming the file went out.

Media decryption follows document 101463: the per-URL `aeskey` is a 32-byte AES-256-CBC key used directly (a base64 32-byte key is accepted too), its first 16 bytes the IV, and PKCS#7 padding goes to a multiple of 32 bytes. Only WeCom's own hosts and its signed COS buckets (`ww-aibot-img-…cos.<region>.myqcloud.com`) are fetched, over HTTPS with redirects refused and a signed-URL query left intact. The shared attachment pipeline caps files at 20 MB, well under WeCom's 100 MB file/video callback limit. A download or decrypt failure replies with a clear error; the caption still starts its own turn.

Deferred:

| Type                                            | Why it is deferred                                                | What it needs                                   |
| ----------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------- |
| `template_card` (approval and question buttons) | WeCom's own interactive cards; Orca's prompts work as text today. | A card renderer and `aibot_respond_update_msg`. |
| Welcome message (`event.enter_chat`)            | Low value for a first version.                                    | `aibot_respond_welcome_msg`.                    |

A message of a deferred type gets a one-line reply in WeCom saying the connector cannot read that kind of message yet, so the person is not left waiting.

## 5. Automations and CLI output

### The `wecom.message` rule

- `wecom: ['message']` joins `AUTOMATION_EVENT_KINDS`, and `wecom` joins `LocalChatEventSource`, so the rule runs on this host and not through Orca Cloud.
- As with `telegram.message`, it fires for each new message in a group that does not @mention the bot; a mention asks the bot directly instead.
- It takes `in=` (a group name or a ref from `orca wecom find`), `contains=`, `from=` and `except=`. There is no `subject=`, because WeCom groups have no topics.
- Each matching message is one run, and the run can answer in the group with `orca bot reply` and `--results-to thread` (the "thread" is the group).

One rule differs from Telegram's and needs the owner's decision. Telegram's rule only fires in groups where both the owner and the bot are, because anyone can add a Telegram bot to a group. The WeCom long connection has no call that lists the members of a group, so the connector cannot check that the owner is in it. The plan is to fire in any group the bot is in, and to say so in the rule's help text. See risk 4.

### `orca bot connectors`

WeCom is listed as a local connector with its live state, in the same way as Telegram and Feishu/Lark: **WeCom**, the bot's name, and `Connected`, `Connecting`, `Refused` or `Off`. It never needs a **Sign in** line, so it is not added to `--offer`, which only covers the connectors that need Orca Cloud.

### `orca automations trigger-options`

`wecom.message` is listed for a bot with a WeCom bot linked, with its `in=`, `contains=`, `from=` and `except=` fields, and the rule sentence that says a group message is needed. For a bot without a WeCom bot it is not listed, and saving such a rule is refused with "has no WeCom connector", as for the other sources.

### `orca wecom`

Two verbs from the shared chat-app engine, like `orca telegram`:

- `orca wecom find` lists the owner, the people on **Who can ask** and the groups the bot has seen a message in.
- `orca wecom post <place|owner> '<text>'` posts a Markdown message with `aibot_send_msg`, and prints a ref (`wecom:<botId>:<chatId>`).

`orca bot post --to owner` also works for a bot with a WeCom link.

## 6. Testing plan

Per the repo rules, tests are added only where a silent regression would be costly. UI, RPC wiring and copy are checked by running the app.

**Fake WeCom server.** `src/main/wecom/__tests__/fake-wecom-server.ts` is a `WebSocketServer` on `127.0.0.1` with a random port, in the style of `src/main/lark/__tests__/fake-lark-server.ts` and `fake-telegram-server.ts`. It:

- answers `aibot_subscribe` with `errcode: 0`, or a configured error;
- answers `ping` with `errcode: 0`, or stays silent to test the watchdog;
- pushes scripted `aibot_msg_callback` frames;
- records every frame it receives, so a test can assert on `aibot_respond_msg` and `aibot_send_msg`;
- can send `disconnected_event` and drop the socket.

The host gets the fake server's URL through the lifecycle's `endpointOverride`, the same seam Lark uses for its domain override, so no production code has a test-only branch.

**Cases, each in the test file of the module it protects:**

| Test file                              | Case                                                                                                                                                                              | What a regression would break             |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `connector-bot-wecom-contract.test.ts` | Frame encode and decode; bad `cmd`, missing `req_id`, non-zero `errcode`.                                                                                                         | A wire or parser break.                   |
| `wecom-ws-client.test.ts`              | Subscribe, ping answered and ping unanswered, reconnect with backoff, `disconnected_event` stops the client.                                                                      | A dropped connection going unnoticed.     |
| `wecom-stream-reply.test.ts`           | First frame sent under 5 s after the callback; a frame's `finish`; a new stream id per paragraph; the switch to `aibot_send_msg` at 5 minutes; a frame over 20480 bytes is split. | The 5-second rule and the 6-minute limit. |
| `wecom-message-triggers.test.ts`       | A repeat `msgid` starts one run; a mention starts none.                                                                                                                           | Duplicate automation runs.                |
| `wecom-credential-store.test.ts`       | The file holds no readable Secret; an unreadable file is reported as such.                                                                                                        | A Secret leaking to disk.                 |

**Running it.** `pnpm test src/main/wecom --maxWorkers=2`, then `pnpm tc:node`, `oxlint --threads=2` and `oxfmt --threads=2` on the changed files, and `pnpm check:changed` once before any push.

**Against the real service.** One manual check with a real Bot ID and Secret, after the owner has confirmed the socket can be opened from the target network: a direct message, a group @mention, a turn longer than 5 minutes, and a wrong Secret.

## 7. Size and PR split

For comparison, on this checkout:

| Connector                        | Files in its main folder | Lines without tests  | Lines of tests |
| -------------------------------- | ------------------------ | -------------------- | -------------- |
| Telegram (`src/main/telegram/`)  | 74                       | about 9,600          | about 6,900    |
| Feishu/Lark (`src/main/lark/`)   | 112                      | about 15,300         |                |
| WeCom, first version (text only) | about 38                 | about 4,000 to 4,500 | about 800      |

The first version is about 45% of the Telegram connector by line count, and about half its file count. It is smaller because there is no cloud pairing, no QR flow, no group privacy step, no albums and no forum topics. The whole change, with the shared types, CLI, renderer, phone and locale files, is about 38 new and 62 changed files.

The work is split so that each PR builds, typechecks and can be reviewed on its own. Each builds on the previous one.

| PR                         | Scope                                                                                                        | New / changed files      | What a reviewer can check                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------ | ------------------------------------------------------------------------------------------------------------ |
| 1. Types and contract      | The shared schema and contract files, the `wecomBots` field, the event source, the switch. No behaviour yet. | 3 new, about 10 changed  | The bot record accepts and keeps `wecomBots`; `pnpm tc` passes.                                              |
| 2. Host                    | The main-process folder, the RPC methods, the fake server and the five test files.                           | 22 new, about 10 changed | With the fake server: a callback becomes a conversation event, and a reply goes out within 5 seconds. No UI. |
| 3. Desktop card and dialog | The renderer files and the 12 desktop locale files.                                                          | 7 new, about 10 changed  | Bot ID and Secret can be entered; the card shows the state.                                                  |
| 4. CLI and automations     | `orca wecom`, `wecom.message`, `trigger-options`, `orca bot connectors`, the agent guides.                   | 2 new, about 12 changed  | The commands print what section 5 says.                                                                      |
| 5. Phone and docs          | The mobile list and locale files, `docs/site`.                                                               | 1 new, about 20 changed  | The phone lists the connector.                                                                               |
| Later                      | Media, outbound files, template cards, welcome message.                                                      |                          | Each on its own after the first five.                                                                        |

PR 2 is the largest and the one that needs a real WeCom bot to be checked properly.

## 8. Open risks and questions for the owner

1. **The WeCom socket from the intranet.** From this server, an HTTPS request to `openws.work.weixin.qq.com` reaches the host (it answers 404 to a plain request, which is expected for a WebSocket-only address). That shows the name resolves and TLS works, not that a WebSocket upgrade is allowed through the proxy. Only a real subscribe proves it. If it is blocked, the connector cannot work on that network, and no change to Orca will fix that.
2. **One connection per bot.** Two Orca hosts linking the same Bot ID will keep removing each other. The owner has to choose which host runs each WeCom bot. Question: should Orca refuse a second link on another host of the same account, or only show the warning?
3. **Time limits are from a secondary source.** The 5-second reply limit, the 6-minute stream limit, the 24-hour async window and the 30-second heartbeat come from the CodeBuddy guide and the SDK. The WeCom page's own reply sections could not be read here. They must be confirmed on the WeCom developer site before PR 2 is finished.
4. **Who a `wecom.message` rule hears.** The connector cannot see who is in a WeCom group, so it cannot apply the "owner is in the group" rule Telegram uses. Question: is it acceptable that the rule fires in any group the bot is in, or should the rule be left out until WeCom offers a member list?
5. **User ids.** `from.userid` is an encrypted id unless the bot's creator is a company super administrator. Who can ask and `find` work with either, but a person has a different id on each bot. Question: is the bot created by a super administrator, so names can be looked up later?
6. **Secret storage on a headless server.** The Secret is sealed with the operating system's credential store. On a Linux server with no desktop keyring that sealing may be unavailable, and the connector would report its credentials as unreadable, as Telegram and Feishu/Lark would. Question: is the WeCom bot to be run from a desktop app or from `orca serve` on a server? If a server, this must be tested there first.
7. **Upstream acceptance.** Outside contributors must open an issue and link it from the PR, and maintainers often re-implement a community PR. Question: is the aim an upstream contribution, or a fork that the owner runs? That decides how much the locale files and docs site must be completed in the first version.
8. **Rate limits.** WeCom says repeated subscribes are rate limited, and gives no number for messages per minute. A busy group with many turns could hit it. Unknown until measured.
9. **Markdown support.** The stream content is documented as Markdown, but which Markdown elements WeCom renders is not stated. Code blocks in agent answers are the case to check.
