# Private Home Chat memory

Load this folder as a development plugin on the computer that runs the bot. Approve the trusted worker. As the bot owner, open **Settings → Bots → Nova → Soul and memory → Memory plugin** on that desktop and choose `local.bot-memory`. The picker lists approved workers that declare `"botMemoryProvider": true` in a version 2 manifest.

In Nova's unshared Home Chat on the host desktop, send `Remember: use the demo dataset`. After it succeeds, ask Nova which dataset to use. The worker keeps one note per bot in RAM until it stops. It makes no network requests. To disconnect, select **Off** in the same picker.

## Data contract

One provider per trusted worker. The worker SDK exports `BotMemoryProvider` and `BotMemoryInput` from `orca/worker`. Call `orca.memoryProviders.register(provider)` once and keep its disposable to unregister.

Only ordinary text messages typed in the host's desktop window qualify. Messages from paired devices (including mobile and remote clients), agents, connectors, automations or unknown senders are skipped. A message with attachments skips both recall and retention, including its accompanying text. A provider selected midway through a turn cannot retain that turn's opener.

Both callbacks receive the bot ID and up to 8,000 characters of the owner's message text. Secret-like text is redacted on a best-effort basis. Assume the worker can read and forward anything you type. Enable only plugins you trust. No files, tools or assistant transcripts are passed.

`beforeTurn(input, signal)` returns a note or null. The host quotes up to 4,000 characters as untrusted data and waits at most 1.5 seconds. Optional `afterTurn(input, signal)` receives the opening message of a successful turn. Make writes idempotent. A timeout or plugin failure leaves chat available. Native memory is independent. Disconnecting does not erase data a plugin already stored.
