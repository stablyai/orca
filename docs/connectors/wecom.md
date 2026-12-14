# WeCom Connector

Connect an Orca bot to a WeCom (企业微信) AI bot (智能机器人) over its official WebSocket long connection. Orca connects out from your computer or a paired `orca serve` host to `wss://openws.work.weixin.qq.com`, so there is no public callback URL, no tunnel, and no message content passing through Orca Cloud.

## Setup

1. In the WeCom admin console, open the AI bot and turn on **API 模式** with the **长连接** (long connection) option. The other option — a callback URL — cannot reach a laptop.
2. Copy the bot's **BotID** and its long-connection **Secret**. This Secret is not the callback Token or EncodingAESKey; the two modes are mutually exclusive, and switching to the URL mode closes the long connection.
3. In Orca: **Connectors → Add → WeCom**, paste the BotID and Secret, then **Connect**.
4. The card shows a pairing code. Send `pair <code>` to the bot in a WeCom direct message. Only that sender becomes the owner; the first message a bot ever receives can never make its sender the owner.

The Secret is sealed into `~/.orca/wecom/bots.enc` through the OS secret store with owner-only permissions, and it is never shown again, logged, or included in status or diagnostics.

## Using the Bot in WeCom

- **Direct messages**: anyone the bot may answer can message it directly.
- **Group chats**: WeCom only delivers a group message to the bot when the sender **@mentions** it; Orca relies on that platform rule and never treats an `@` inside someone's text as permission. Every group message is still checked against Who can ask.
- **Who can ask**: the paired owner first. Everyone else gets one notice an hour telling them to ask the owner, and never wakes the agent.
- **Owner only, by user id**: members are matched by WeCom user id, so a rename in the directory changes nothing.

## One Connection Per Bot

WeCom allows a single long connection per AI bot. When another client subscribes the same BotID, WeCom disconnects the older one and tells it why.

- Orca treats that as **Connected elsewhere**: it stops competing instead of reconnecting in a loop, and the card offers **Reconnect** for when the other client is gone.
- The desktop, `orca serve` and `orcad` each keep their own data folder, so a BotID saved on two of them means they take the connection from each other. Keep a bot connected in one place.
- Nothing is replayed after a takeover: replies the bot still owed are dropped rather than delivered to the wrong connection.

## Replies and Limits

- The platform expects an answer within **5 seconds**. Orca opens a streamed reply immediately (it updates in place), then finishes it with the agent's answer.
- A stream lives at most **10 minutes**; a slower turn's answer is posted as its own Markdown message instead, on the same callback.
- A conversation allows 30 messages a minute and 1000 an hour. Orca sends one answer per turn, not a message per token.
- Replies are accepted for 24 hours after the message that asked. A restart reserves the time it needs to reconnect first, so an answer that can no longer be delivered is never reported as delivered.

## Not Included Yet

Contacts, proactive outreach, approval cards, and automation triggers are out of scope for this connector. Attachments (images, files, video) are not read; the bot says so and asks for the text instead.

## Troubleshooting

- **Credential refused**: WeCom rejected the BotID or Secret. Copy both again from the bot's API settings. A wrong Secret is retried a few times and then stops, so it never spins forever.
- **Connected elsewhere**: another Orca host or another app holds the connection. Close it there, then click **Reconnect**.
- **Nothing arrives in a group**: check the message @mentions the bot, and that the sender is the owner or someone the bot lists.
- **Nothing arrives at all**: check the admin console still has API mode set to the long connection; switching to the callback URL mode closes this one.
