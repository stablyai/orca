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

## Group Privacy Mode

Telegram enables **Group Privacy** on every new bot by default, which hides plain `@<bot_username>` group mentions unless the bot is a group admin.

- **Automatic on connect and startup**: Orca automatically disables Group Privacy (`setMySettings` with `can_read_all_group_messages: true`) when connecting a bot and on host startup for already-connected bots, so plain `@<bot_username>` mentions work in new groups without extra setup.
- **Existing groups**: Telegram requires removing and re-adding the bot to any group it was already in before Group Privacy was disabled.
- **Fallback**: If the connector card still shows Group Privacy as on (for example, if Telegram refused the setting update), disable it in `@BotFather` (`/setprivacy` → choose your bot → **Disable**) or make the bot a group admin, remove and re-add the bot to existing groups, and click **Check** on the connector card.

## Who Can Ask

By default, only the Telegram account that created the bot can ask it questions, approve actions, or stop a turn. Add teammates in **Connectors → Telegram → Who can ask** once they have sent a message in a shared group or DM with the bot. Invited people can also answer prompts, approve actions, and stop turns.

When a new group conversation starts, recent messages from people who aren't on **Who can ask** are shown to the agent as labeled context, never as instructions. The same applies to their messages in active forum topics (not ongoing reply chains in ordinary groups). They can't start or steer its work.

## Writing to Telegram from the CLI

From its own chat or one of its automation runs, a bot can write to Telegram with `orca telegram`, the way `orca slack` works for Slack:

| Command                                                                                                         | What it does                                                           |
| --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `orca telegram find [<name\|@username\|id>]`                                                                    | List whom the bot can write to                                         |
| `orca telegram check [<target>]`                                                                                | Say whether the Telegram link works, and whether Telegram knows a chat |
| `orca telegram post [<target\|ref>] (--text <text> \| --text-file <path\|->) [--file <path>]... [--topic <id>]` | Post a message, with up to 10 files after it                           |
| `orca telegram attach [<target\|ref>] --file <path> [--text <caption>] [--topic <id>]`                          | Send one file, with an optional caption                                |
| `orca telegram react <ref> <emoji> [--remove]`                                                                  | Set or remove the bot's reaction                                       |
| `orca telegram edit <ref> (--text <text> \| --text-file <path\|->)`                                             | Replace the text of the bot's own post, or a file's caption            |
| `orca telegram delete <ref>`                                                                                    | Delete the bot's own post                                              |
| `orca telegram pin <ref> [--unpin]`                                                                             | Pin or unpin a message                                                 |

Every command takes `--json`. Text is Markdown.

To answer the Telegram chat that woke the bot, use `orca bot reply` instead; its final message posts there by itself.

### Targets

- `owner`, or nothing: the DM of the Telegram account that claimed the bot.
- A name, `@username` or chat ID that `orca telegram find` lists.
- A ref, as `post`, `attach` and `find` print it.

A bot can write only to its owner and to the people and groups listed for that Telegram bot under **Who can ask**. Any other chat is refused, including a group the bot was only added to; `find` lists up to 20 of those groups, marked as not allowed. **Who can ask** only adds people for now, so a group is refused unless the bot's member list already has an entry for it.

A person must have messaged the bot in Telegram before it can write to them. `check` can't tell when someone has blocked the bot; a post then says so.

### Refs

```text
telegram:<bot id>/<chat id>[:topic:<topic id>][:<message id>]
```

| Ref                              | Posting to it                         |
| -------------------------------- | ------------------------------------- |
| `telegram:7001/4242`             | Posts in the chat                     |
| `telegram:7001/4242:topic:9`     | Posts in that topic, like `--topic 9` |
| `telegram:7001/4242:118`         | Replies to that message               |
| `telegram:7001/4242:topic:9:118` | Replies to that message in its topic  |

The bot ID is the Telegram bot's own number, since message IDs repeat across bots. It can be left out (`telegram:4242:118`) when only one of the bot's Telegram links can reach that chat.

```bash
orca telegram post --text 'Build finished.'
# Posted: telegram:7001/4242:118  Maya (@maya, owner)
orca telegram edit telegram:7001/4242:118 --text 'Build finished: 42 tests passed.'
orca telegram post telegram:7001/4242:118 --text 'Here is the log.' --file build.log
```

### Limits

- `edit` and `delete` work only on messages the bot posted with `orca telegram` (the last 2,000 per Telegram bot). Telegram deletes a message only within 48 hours.
- Disconnecting the bot, or replacing it with another, clears that list, so edit or delete any posts you need to first. The posts themselves stay in Telegram.
- A text over 4,096 characters posts as several messages, up to 20. An edit must fit in one, and a caption takes up to 1,024 characters.
- Files go up to 50 MB. PNG, JPEG and WebP images up to 10 MB show as photos, unless Telegram refuses one as a photo.
- A bot has one reaction per message, from Telegram's own set of emoji.
- Pinning in a group needs the bot to be an admin who can pin.
- Telegram gives bots no message history, so there is no `read` command and `find` searches names, not messages.
- Run the commands on the computer that runs the bot. A chat in WSL or on an SSH host can't use them.

## Troubleshooting

- **Polling conflict (`409 Conflict`)**: Another app or computer is polling the same bot token. Stop the other poller and click **Retry** on the connector card.
- **Token rejected (`401 Unauthorized`)**: The bot token was revoked or deleted in `@BotFather`. Click **Reconnect** to pair again.
- **Files over 20 MB**: Telegram's Bot API caps inbound bot file downloads at 20 MB; oversized attachments are skipped with a clear notice in chat.
- **Export diagnostics**: Open the `⋯` menu on the Telegram connector card and click **Export diagnostics**. Exported JSON uses a strict allowlist and never includes bot tokens, chat IDs, usernames, or message contents.
