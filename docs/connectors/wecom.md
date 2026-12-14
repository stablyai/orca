# WeCom Connector

Connect an Orca bot to a WeCom (企业微信) AI bot (智能机器人) over its official WebSocket long connection. Orca connects out from your computer or a paired `orca serve` host to `wss://openws.work.weixin.qq.com`, so there is no public callback URL, no tunnel, and no message content passing through Orca Cloud.

## Setup

1. In the WeCom admin console, open the AI bot and turn on **API 模式** with the **长连接** (long connection) option. The other option — a callback URL — cannot reach a laptop.
2. Copy the bot's **BotID** and its long-connection **Secret**. This Secret is not the callback Token or EncodingAESKey; the two modes are mutually exclusive, and switching to the URL mode closes the long connection.
3. In Orca: **Connectors → Add → WeCom**, paste the BotID and Secret, then **Connect**.
4. The card shows a pairing code, e.g. `pair 418203`. Send that in a **direct message** to the bot in WeCom.

The Secret is sealed into `~/.orca/wecom/bots.enc` through the OS secret store with owner-only permissions. It is never shown again, never written to a log, and never part of connection status or diagnostics.

### Pairing and Who Can Ask

- Sending the code is the only way to become the owner, and it is the first message the bot can act on: the first message a stranger happens to send can never make them the owner.
- Pairing happens only in a direct chat. A group message never pairs, even with the right code.
- The code lasts one hour, allows five wrong guesses per sender and ten per code, and Orca mints at most three an hour per bot. Reading the card again shows the same live code rather than a new one. The code itself is not saved: a restart before anyone pairs mints a new one (with its per-hour allowance), while a confirmed owner is saved and stays paired across restarts, so the code is gone for good once an owner exists.
- Afterwards the paired owner can ask, and so can anyone the bot already lists for this BotID (its Who can ask members). Members are matched by WeCom user id, so renaming someone in the directory changes nothing.
- Everyone else gets one notice an hour telling them to ask the owner, and the agent never wakes for them.
- This version has no invitation or removal UI and no directory integration: the paired owner and members already on the bot's record are the whole of Who can ask, so in practice a bot with no recorded members answers only its owner.

## Using the Bot in WeCom

- **Direct messages**: the paired owner, and any member the bot already lists for this BotID, can message it directly.
- **Group chats**: WeCom's own rule is that a group message reaches an AI bot only when it @mentions the bot, so a normal group message never arrives here. Orca relies on that delivery rule and does not decide a mention from the text: an `@` typed inside a message grants nothing, and every group message that does arrive is still checked against Who can ask.
- Each conversation is keyed by the bot, the chat type and WeCom's own chat id, so a group and a direct chat that share an id — or two bots — can never answer into each other.

## One Connection Per Bot

WeCom allows a single long connection per AI bot. Per its documentation, when another client subscribes the same BotID, WeCom disconnects the older connection and says why.

- Orca treats that as **Connected elsewhere**: it stops competing instead of reconnecting in a loop, and the card offers **Reconnect** for when the other client is gone.
- Replies this host still owed are dropped at that moment, so nothing is delivered to whoever holds the connection now; they stay owed in the journal and are given up on rather than reported as sent.
- The desktop, `orca serve` and `orcad` each keep their own data folder, so a BotID saved on two of them means they take the connection from each other. Keep a bot connected in one place.

## Replies and Limits

- WeCom's callback expects an answer quickly — Orca opens a streamed reply immediately, so the answer starts in place, and finishes that stream with the agent's answer. The stream's acknowledgement is not waited on before the agent starts working.
- Whether the answer finishes that stream or arrives as its own message follows the platform's receipt for the opening frame: accepted, it is finished in place; refused, or still unanswered when the answer is ready (Orca waits at most a second), the answer is posted as a separate message on the same callback, so the asker can see a placeholder and the answer beneath it. A turn that could not start is told the same way, and nothing here waits indefinitely.
- Those are Orca's own waits, not the platform's: WeCom's official Node SDK sends one frame per callback at a time and stops waiting for an acknowledgement after about five seconds, so an answer queued behind an unacknowledged opening frame is sent once that wait ends. The platform's own reply, stream and rate limits are its documented ones, not something Orca can verify from here.
- A stream can be refreshed for at most **10 minutes**; a slower turn's answer is posted as its own Markdown message instead, on the same callback.
- Per WeCom's documented limits, a conversation allows 30 messages a minute and 1000 an hour, and a reply is accepted for 24 hours after the message that asked. One turn sends two frames (the placeholder and its finish), not a message per token.
- Long answers are cut at the platform's 20480-byte cap, on a character boundary.
- A reply stops being owed only after WeCom acknowledges the frame, so a refused or timed-out reply is retried and never reported as delivered. After 8 refused tries, or once its 24-hour window has closed, Orca gives up on that reply, logs it, and leaves it owed rather than claiming success.
- Reply state lives beside the credentials (`~/.orca/wecom/state.json`), so a restart on the same host can still answer what it owed. Dropping the Secret or deleting the bot drops those bindings with it.

## Not Included Yet

Contacts, invitations, proactive outreach, approval cards, and automation triggers are out of scope for this connector. Attachments (images, files, video) are not read; the bot says so and asks for the text instead. Voice messages use the platform's own transcript.

## Troubleshooting

- **Credential refused**: WeCom rejected the BotID or Secret. Copy both again from the bot's API settings. A wrong Secret is retried a few times, the card says why while it retries, and then it stops instead of spinning forever.
- **Connected elsewhere**: another Orca host or another app holds the connection. Close it there, then click **Reconnect**.
- **No pairing code**: the bot already has an owner, so there is nothing to pair. Disconnect and connect again to start over — that also drops the replies still owed.
- **Nothing arrives in a group**: check the message @mentions the bot, and that the sender is the owner.
- **Nothing arrives at all**: check the admin console still has API mode set to the long connection; switching to the callback URL mode closes this one.
