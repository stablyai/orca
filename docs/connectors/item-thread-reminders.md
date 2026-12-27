# Follow up on Item changes in the original Slack thread

The Items host records status events for `needs_you`, `waiting` and `done`. A qualifying creation also counts. The desktop, paired mobile and CLI share the host write path. Choose one reminder producer per bot. Native-only mode suppresses plugin events for that bot while Bots is enabled. Independent scripts and native mail do not share delivery receipts.

## Enable internal reminders

No plugin or Slack token is needed. On a build containing this feature, start the **host that owns the Items database** with all three environment variables set.

| Variable                            | Value                                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------- |
| `ORCA_ITEM_REMINDER_PRODUCER`       | `native-only`                                                                   |
| `ORCA_NATIVE_ITEM_REMINDER_PROFILE` | Exact absolute path returned by the host for this profile's user data directory |
| `ORCA_NATIVE_ITEM_REMINDER_BOT`     | ID of one enabled bot in that profile                                           |

The feature is off by default. Setting variables in a shell connected to an already running host does not change that host. Remove them and restart the host to stop delivery. Previously queued work can resume on re-enabling. The host chooses the producer when it dispatches each write. Turning Bots off during a write leaves its native reminder queued. Turning Bots on during a write leaves that event eligible for authorized plugin subscriptions only.

While a bot is paused, pending reminders wait. New writes made during the pause do not enqueue reminders or publish plugin events. Resuming the bot retries existing reminders without replaying those writes. Events committed while the feature is disabled are not imported.

Create an Item in a bot-owned Slack thread. From another conversation, change it to **Needs you** with a question. After 20 minutes, allow up to another minute for the host to check the queue. If the Item is still eligible and the original chat can take mail, look for one internal status message from `orca:items` in that chat. It identifies the Item and event and points to the original thread. A reminder may wake the agent and incur usage. It grants no connector access and does not send a Slack message.

The host stores pending events in the Item transaction and recovers them on startup and after writes, scheduling the next due event and backing off on failures. It rechecks the binding, owner, assignment and current status. A retry reuses the same mail ID. Each reminder gets up to five timed retries using the host’s structured mail backoff. Unread or unreachable reminders remain pending after that. Later Item writes trigger a freshness check without renewing the retry budget. Restarting the host, resuming the bot or opening the affected chat with `bots.chats.open` requests another pass. Only a mailbox read confirms delivery. If the status is superseded, the thread link is removed, or the bot is deleted, pending unread mail remains only in the audit history. A crash during wakeup can repeat the wake. A same-Item change made in response to reminder mail is suppressed. If the host cannot establish the origin, including when the current turn first appears after the write began, the host records `origin_unknown` and does not schedule the reminder.

Resetting orchestration messages or all orchestration data stops retries for reminders already claimed for delivery. The host keeps the event ID to prevent replay. A tasks-only reset leaves mail intact. Reminders still waiting for their first delivery remain scheduled.

A reminder asks for review even if someone may already have replied. Only a structured, text-only question from the owning chat can be marked covered automatically. The host must observe a posted reply from a turn handling only that reminder, then see the same message and exact full question text in an authorized read of the original thread. The feature initiates no reads. Partial answers, unlinked replies and final results stay unverified. Verification does not retract delivered mail.

## Subscribe a desktop worker instead

Declare this subscription in a format 2 plugin with a `main` entry, `execution: "trusted-worker"`, the `workspace:read` capability, and `engines.orca: ">=1.4.312"`.

```json
{
  "on": "bot.item.committed",
  "scope": {
    "botId": "<item owner's bot ID>",
    "workspaceId": "folder:<bot.folderWorkspaceId>",
    "slackTeamId": "<Slack team ID>"
  }
}
```

Put the entry in `contributes.events`. Orca matches all three IDs before it starts the worker for delivery. It resolves the Slack destination from the Item's owning chat, including its lineage after a chat reset. It needs one matching bot-owned thread link in the bot's folder and a connected Slack team. Paused bots, muted or blocked links, home chats, and DMs without a thread timestamp are skipped.

Register `orca.events.on('bot.item.committed', handler)` in the worker's activation function. The handler receives `itemId`, `eventId`, `botId`, `workspaceId`, `status`, `occurredAt` (epoch milliseconds), and `slack: { teamId, channelId, threadTs }`. Use `threadTs` to identify the parent message. The event carries no Item text, attachments, chat titles, or credentials.

Use `(itemId, eventId)` as the script's idempotency key. Unchanged writes, rollbacks, comments, and internal maintenance produce no signal. A fresh question or blocker note can create a new status record even when the status label stays the same. Keep the handler read-only to avoid feedback. A trusted handler deliberately making another qualifying Item write creates a separate event.

Delivery is live and best effort. If the host or worker stops around a commit, or the worker's event queue is full, the Item remains committed and there is no event replay. The event requires a desktop host running the plugin service. Panels and synthetic `plugin dev emit` calls cannot produce this event.
