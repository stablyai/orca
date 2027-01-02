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
- **Private chat topics**: If you connected your bot before Orca v1.4.313, your messages stay in one chat unless the bot owner turned topics on. Reconnecting the same Telegram bot leaves its topic setting unchanged. If you create a new bot, or remove the bot from Orca and connect it again, Orca asks Telegram to enable topics. The bot owner can turn topics on or off in `@BotFather`. Orca can name a topic you didn't name after the words of its very first message, if it gets to that message within 30 seconds of the topic being made. Telegram's own name stays if that message has no words, is forwarded, is only a command, or reaches Orca without its topic's number or not directly after the topic was made. A name you give the topic after Orca has read its first message stays; one you give before that can be replaced.
- **Groups**: Add `@<bot_username>` to a group and mention it (`@<bot_username> ...`). Reply to any message in that reply chain to continue without mentioning it again.
- **Albums**: Several pictures or files sent at once are one request. The bot waits about a second for the last one, then attaches the first 4 files and lists the others for the bot to download when needed.
- **Forwarded messages**: Forward a message to have it handled. The bot reads all of it and starts, as somebody else's words, with the name of who wrote it when Telegram gives one: a forwarded text never answers a question or approves anything. Write what to do with it as your own message. In a group, a mention inside a forwarded text doesn't count as mentioning the bot.
- **Forum supergroups**: Mention `@<bot_username>` inside a topic to bind that topic to a conversation; subsequent messages from authorized people in that topic continue automatically.
- **Notification sounds**: "Working on it…" and the progress text a bot posts while answering your Telegram request arrive silently, including text long enough to be sent as `reply.md`. The final answer, question and approval cards, failure notices, and files the bot attaches still notify you. If a bot ends its turn without a final message and its last post was silent, one line that does notify you, "I've replied above.", quotes the last one. If your next message arrives before that turn ends, the line may wait until the bot has handled that message too, and is not sent if an answer, card, file or failure notice notifies you first.

## Group Privacy Mode

Telegram enables **Group Privacy** on every new bot by default, which hides plain `@<bot_username>` group mentions unless the bot is a group admin.

- **Automatic on connect and startup**: Orca automatically disables Group Privacy (`setMySettings` with `can_read_all_group_messages: true`) when connecting a bot and on host startup for already-connected bots, so plain `@<bot_username>` mentions work in new groups without extra setup.
- **Existing groups**: Telegram requires removing and re-adding the bot to any group it was already in before Group Privacy was disabled.
- **Fallback**: If the connector card still shows Group Privacy as on (for example, if Telegram refused the setting update), disable it in `@BotFather` (`/setprivacy` → choose your bot → **Disable**) or make the bot a group admin, remove and re-add the bot to existing groups, and click **Check** on the connector card.

## Who Can Ask

By default, only the Telegram account that created the bot can ask it questions, approve actions, or stop a turn. Add teammates in **Connectors → Telegram → Who can ask** once they have sent a message in a shared group or DM with the bot. Invited people can also answer prompts, approve actions, and stop turns.

When a new group conversation starts, recent messages from people who aren't on **Who can ask** are shown to the agent as labeled context, never as instructions. The same applies to their messages in active forum topics (not ongoing reply chains in ordinary groups), where the agent also sees what people who can ask say to each other. What other bots wrote in the group, when Telegram delivers it, is shown in the same places with the same labels, and marked as a bot's: at most their 10 newest messages, beside the 20 kept for everyone else. People who aren't on the list can't ask it or steer its work. A `telegram.message` automation is separate: anyone in the group can start it, unless the rule names people. When someone who can ask replies to a message, the agent is shown that message, or the part they quoted, as context too, labeled when its author isn't on **Who can ask**.

Another bot can ask too, in a group only: it must be on **Who can ask** and write `@<bot_username>` or `/command@<bot_username>` in its message; a reply alone doesn't count. It appears in the list once it has written in a shared group. After 20 requests from bots in a row, a person has to ask in that group, or its topic, before it goes on. Telegram delivers one bot's message to another in a group only when at least one of the two has **Bot to Bot Communication Mode** on, so it is enough to turn it on for your own bot: open `@BotFather`'s Mini App, choose the bot, then **Bot Settings**.

## Posting from the CLI

From a bot's chat or one of its automation runs, the bot can list reachable people and groups and post directly as its Telegram bot:

```bash
orca telegram find
# telegram:7001:4242  Maya (@maya, owner)
# telegram:7001:5151  Sam (@sam)
# telegram:7001:-1009001  Launch (Telegram group)
orca telegram post @sam 'The build is green.'
# Posted: telegram:7001:5151:118  Sam (@sam)
orca telegram post telegram:7001:5151:118 'Deployed too.'
orca telegram post telegram:7001:-1009001 'The build is green.'
orca telegram attach @sam --file report.pdf --text 'The weekly report.'
```

- Only the claimed owner, seen people on **Who can ask**, and groups that both the bot and its owner are in are reachable, once the bot has seen a message there; anyone else is refused. The owner must be in the group because anyone on Telegram can add a bot to a group of their own. A group the owner put on **Who can ask** is reachable without the owner in it; the bot still has to be. A group that isn't on **Who can ask** takes the ref that `find` prints, not its name. A group on that list also takes the name it has there; if a person has the same name, nothing is sent and both refs are listed. `find` checks at most 50 groups, those on **Who can ask** first, then the newest. Posting to a group lets nobody there ask the bot. Telegram does not allow bots to start conversations with users who have not messaged the bot first.
- `orca bot reply --text 'Ship it?' --choice 'Yes' --choice 'Not yet'` puts buttons under the bot's reply. The owner and the people on **Who can ask** can press one, a group on that list doesn't count: the first press is the answer and comes back to the bot as that person's message. Buttons work for seven days, also after a restart; only the newest 500 questions keep theirs.
- Posting to a printed message ref replies under that message. To answer the conversation that woke the bot, use `orca bot reply`.
- `attach` sends a file of up to 50 MB to the same places. PNG, JPEG and WebP pictures up to 10 MB show inline; a picture Telegram refuses goes as a file. A GIF is sent as a file, which Telegram plays. Run it on the computer that runs the bot. A comment of up to 1,024 characters goes with the file; a longer one goes first, as its own message.

## Troubleshooting

- **No answer in a group**: Use the bot's `@<bot_username>`, or reply to one of its messages. Typing only its display name does not start a conversation, even with Group Privacy off.
- **Polling conflict (`409 Conflict`)**: Another app or computer is polling the same bot token. Orca tries again up to 3 times, 30 seconds apart, and then stops listening. Stop the other poller and click **Retry** on the connector card.
- **Token rejected (`401 Unauthorized`)**: The bot token was revoked or deleted in `@BotFather`. Click **Reconnect** to pair again.
- **Files over 20 MB**: Telegram's Bot API caps inbound bot file downloads at 20 MB; oversized attachments are skipped with a clear notice in chat.
- **Export diagnostics**: Open the `⋯` menu on the Telegram connector card and click **Export diagnostics**. Exported JSON uses a strict allowlist and never includes bot tokens, chat IDs, usernames, or message contents.
