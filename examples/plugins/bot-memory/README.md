# Private Home Chat memory

Load this folder as a development plugin on the computer that runs the bot. Approve the trusted worker. As the bot owner, open **Settings → Bots → Nova → Soul and memory → Memory plugin** on that desktop and choose `local.bot-memory`. The picker lists approved workers that declare `"botMemoryProvider": true` in a version 2 manifest.

In Nova's unshared Home Chat on the host desktop, send `Remember: use the demo dataset`. After it succeeds, ask Nova which dataset to use. The worker keeps one note per bot in RAM until it stops. It makes no network requests. To disconnect, select **Off** in the same picker.

## Data contract

One provider per trusted worker. The worker SDK exports `BotMemoryProvider` and `BotMemoryInput` from `orca/worker`. Call `orca.memoryProviders.register(provider)` once and keep its disposable to unregister.

Only ordinary text messages typed in the host's desktop window qualify for private Home Chat. Messages from paired devices (including mobile and remote clients), agents, automations, or unknown senders are skipped. Connector messages are skipped in private Home Chat and by providers without `sharedChannelIsolation: true`; a provider with that capability receives host-verified shared-channel and non-owner connector text without quoted context or attachments. A message with attachments skips both recall and retention, including its accompanying text. A provider selected midway through a turn cannot retain that turn's opener.

Both callbacks receive the bot ID and up to 8,000 characters of the message text. Secret-like text is redacted on a best-effort basis. Assume the worker can read and forward anything you type. Enable only plugins you trust. No files, tools or assistant transcripts are passed.

`beforeTurn(input, signal)` returns a note or null. The host quotes up to 4,000 characters as untrusted data and waits at most 1.5 seconds. Optional `afterTurn(input, signal)` receives the opening message of a successful turn. Make writes idempotent. A timeout or plugin failure leaves chat available. Native memory is independent. Disconnecting does not erase data a plugin already stored.

## Shared channels and non-owner chats

By default a provider is called only for the owner's unshared private Home Chat. To opt into shared-channel and non-owner chats, also declare `"sharedChannelIsolation": true` in the version 2 manifest. The host then skips unknown or conflicting chats and passes the verified read-only scope fields on `BotMemoryInput`: `chatVisibility` (`private-home`, `shared-channel`, `non-owner`, or `unknown`), `isSharedChannel`, optional `externalWorkspaceId`, `externalChannelId` and `requesterId`, `isOwnerRequester`, and `personalMemoryAllowed` (true only for `private-home`). With this capability, host-verified shared-channel and non-owner connector text — excluding quoted context and attachments — is passed with `personalMemoryAllowed: false`. Providers must keep shared-channel and requester data isolated from owner personal memory. Without this capability, shared-channel and non-owner recalls and retains are skipped.
