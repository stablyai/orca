# Telegram Connector

Connect any Orca bot to its own Telegram bot using one-tap setup (Telegram Managed Bots). After setup, Orca connects directly from your computer or paired `orca serve` host to Telegram's official Bot API over outbound HTTPS long polling — chat messages never pass through Orca Cloud.

## One-Tap Setup

1. Open your bot in Orca and go to **Connectors → Add → Telegram**.
2. Scan the QR code with your phone or click **Open in Telegram**.
3. Telegram opens a pre-filled **Create New Bot** sheet with your bot's name and suggested `@username`. Tap **Create Bot**.
4. Orca receives the bot token once from the pairing handoff (deleted from the cloud on first read), encrypts it locally in `~/.orca/telegram/bots.enc` (with polling offsets and thread state stored in `~/.orca/telegram/state.json`), and starts listening immediately.
5. Verify the **Signed in as** line matches your Telegram account (click **Not you?** to disconnect and restart with another account).

## Using Your Bot in Telegram

- **Direct messages**: Message `@<bot_username>` directly to start or continue a conversation.
- **Groups**: Add `@<bot_username>` to a group and mention it (`@<bot_username> ...`). Reply to any message in that reply chain to continue without mentioning it again.
- **Forum supergroups**: Mention `@<bot_username>` inside a topic to bind that topic to a conversation; subsequent messages from authorized people in that topic continue automatically.

## CLI

These commands require the Orca host to start with `ORCA_TELEGRAM_CONNECTOR=1`. Setting it only for the CLI process does not enable the connector on a running host.

- `orca telegram status [--bot <name|id>]` shows linked Telegram bots and polling status.
- `orca telegram allowlist list --bot <name|id>` shows the owner and the people allowed for that link. Add `--telegram-bot <id>` if the Orca bot has multiple Telegram links.
- From the Orca bot's chat on its host, run `orca telegram send --to <user-id> --text 'Build finished.'` to message its claimed owner or an allowlisted person. The recipient must already have started a chat with that Telegram bot.

Use the connector UI to add or remove a Telegram token and to manage **Who can ask**.

## Group Privacy Mode

Telegram enables **Group Privacy** on every new bot by default, which hides plain `@<bot_username>` group mentions unless the bot is a group admin.

- **Automatic on connect and startup**: Orca automatically disables Group Privacy (`setMySettings` with `can_read_all_group_messages: true`) when connecting a bot and on host startup for already-connected bots, so plain `@<bot_username>` mentions work in new groups without extra setup.
- **Existing groups**: Telegram requires removing and re-adding the bot to any group it was already in before Group Privacy was disabled.
- **Fallback**: If the connector card still shows Group Privacy as on (for example, if Telegram refused the setting update), disable it in `@BotFather` (`/setprivacy` → choose your bot → **Disable**) or make the bot a group admin, remove and re-add the bot to existing groups, and click **Check** on the connector card.

## Who Can Ask

By default, only the Telegram account that created the bot can ask it questions, approve actions, or stop a turn. Add teammates in **Connectors → Telegram → Who can ask** once they have sent a message in a shared group or DM with the bot. Invited people can also answer prompts, approve actions, and stop turns.

When a new group conversation starts, recent messages from people who aren't on **Who can ask** are shown to the agent as labeled context, never as instructions. The same applies to their messages in active forum topics (not ongoing reply chains in ordinary groups). They can't start or steer its work.

## Troubleshooting

- **Polling conflict (`409 Conflict`)**: Another app or computer is polling the same bot token. Stop the other poller and click **Retry** on the connector card.
- **Token rejected (`401 Unauthorized`)**: The bot token was revoked or deleted in `@BotFather`. Click **Reconnect** to pair again.
- **Files over 20 MB**: Telegram's Bot API caps inbound bot file downloads at 20 MB; oversized attachments are skipped with a clear notice in chat.
- **Export diagnostics**: Open the `⋯` menu on the Telegram connector card and click **Export diagnostics**. Exported JSON uses a strict allowlist and never includes bot tokens, chat IDs, usernames, or message contents.
