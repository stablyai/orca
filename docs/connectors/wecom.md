# WeCom connector

Use **Bots → Connectors → Add → WeCom (企业微信)** to connect an existing Orca Bot to a WeCom smart bot. The host opens an outbound WebSocket through the [WeCom SDK](https://github.com/WecomTeam/aibot-node-sdk). Keep the host running and online. No public callback URL is needed.

## Moving from a plugin

1. Save any reminders you still need. Disconnect the plugin before enabling the native connection. Only one client can hold a BotID at a time. The connector does not read plugin credentials, message history, aliases or schedules.
2. Enable **API 模式 → 长连接** for the smart bot in the WeCom admin console. Enter the BotID and long-connection Secret in Orca on the intended host.
3. Send the pairing command from the Orca card to the smart bot in a **direct message**. Treat the code as private. It expires in an hour and is only accepted in a DM.
4. Send a test question in that DM. Then mention the bot in a group and check the reply stays in the group. Use different BotIDs for additional connections.
5. To switch back, disconnect the native connector before restarting the plugin. Disconnecting deletes the stored Secret and pending reminders for that connection. If the connector is already off, open the saved WeCom card and choose **Disconnect**. This keeps the Orca Bot and does not open a new socket.

## Access and messages

Under **Who can ask**, enter a WeCom user ID and an optional display name. Verify the ID before granting access. Select a member to change their name or clear it to use their ID. Removing a member revokes access. Names never grant access. No company directory is queried.

The owner and admitted members can talk to the bot. Group delivery depends on WeCom sending the mention. Each bot, group and direct chat has a separate conversation. The underlying bot can share tools, files and memory across those conversations. Use a bot with appropriate permissions.

Text, voice transcripts, mixed messages and quoted context are supported. Quoted authors are not inferred. The connector downloads up to four encrypted files or images per message, each up to 10 MiB, from allowed HTTPS hosts without redirects. The agent receives temporary local paths. Unavailable files are identified in the prompt. Cleanup runs at startup and during attachment use for files older than a day. Videos and outbound media are unsupported.

## Replies and reminders

The first answer part uses the incoming callback. Longer answers continue as ordered Markdown messages in the same chat. The connector records acknowledgements to resume interrupted deliveries. A lost acknowledgement or crash can still cause a duplicate. Ordinary replies have a 24-hour cutoff and at most eight failed attempts per process.

Use a separate text message in a DM or mention the bot in a group. Reminders are visible to everyone in the originating chat.

| Message                                                    | Result                                                          |
| ---------------------------------------------------------- | --------------------------------------------------------------- |
| `/remind 10m Take a break` or `10分钟后提醒我休息`         | One reminder in ten minutes                                     |
| `/every 2h Check the queue` or `每隔2小时提醒大家检查队列` | Repeat every two hours                                          |
| `/reminders`                                               | Show your reminders in this conversation with IDs and UTC times |
| `/cancel-reminder <id>`                                    | Cancel one of your reminders in this conversation               |

Use whole minutes, hours or days (`m`, `h`, `d`), from one minute through 365 days. These are connector-local reminders, separate from Orca Automations. They send the supplied text without running an agent. Each sender can have ten reminders per conversation. The encrypted queue holds up to 100 jobs per connection. After a reconnect, missed reminders up to 24 hours old can be sent. Older occurrences are skipped and recurring reminders advance to the next interval.

For up to 30 minutes after a request, the running host can forward the assistant’s final background answer when the journal identifies the original delivery and the live chat still matches. A newer request replaces the tracked origin. Ambiguous turns, raw tool output and manually typed messages are excluded. Tracking stops on host restart. Already queued answers can resume after reconnect.

## Troubleshooting

- **Connected elsewhere** means another client holds the connection. Stop it before choosing **Reconnect**.
- **Credential refused** means you should check the BotID and Secret in the WeCom admin console.
- If a group receives no response, verify the sender has access and mentions the bot. If a reminder has no confirmation, check the syntax and connection before retrying.
- If Orca cannot decrypt the connection store, setup leaves the file intact. Restore access to the original system keychain or restore the encrypted file from a backup on the same host. If neither is possible, deleting the Orca Bot still disconnects it. Orca preserves the unreadable file and records the deletion separately. Once the file is readable again, startup removes the deleted Bot’s registrations without reconnecting them. To retain the Bot, restore access before disconnecting just one registration.
- When one chat refuses a scheduled message, Orca retries that job after 30 seconds. Other chats can still receive their reminders. Orca keeps up to 1,000 command receipts per connection for up to seven days so a repeated callback can reuse its confirmation.

## Using an older release

Before downgrading, back up the profile. Older releases lack WeCom support and can drop the connector card or chat links when editing a Bot. On return, Orca reconciles cards from the encrypted connections and restores saved folder chat links where the original pane is still available. Deleted workspaces and reassigned panes are excluded.
