# Bots

A bot is an agent the user saved, with a name, a home folder and its own chats. The [glossary](../../../docs/GLOSSARY.md) explains bot, structured session, host and runtime. The [architecture page](../../../docs/ARCHITECTURE.md) shows where this folder sits among the processes.

## What this folder owns

- The bot record, the home folder with `SOUL.md` (who the bot is) and `MEMORY.md` (what it remembers), and creating and deleting bots.
- Which chat a message to a bot goes to. The owner and each teammate have their own main chat with a bot, the **Home Chat**.
- What a bot's agent is told at the start and before each turn, and which tools it gets.
- Who may use a bot, and for whom a turn acts.
- Items (the bot's list of work), its work record, group rooms, Look around and Tidy-up (background runs), and where an automation's result is posted.

## What it does not own

| Not here                                                                                 | Where it lives                                                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The chat engine: journal (the saved record of a chat), queue, turns, approvals, recovery | [`src/main/native-chat`](../native-chat/README.md). It gets bot behavior through hooks from [`bot-structured-session-wiring.ts`](./chats/bot-structured-session-wiring.ts), plus a few direct imports                                                                               |
| RPC methods: parsing a call and admitting the caller                                     | [`rpc/methods/bots`](../runtime/rpc/methods/bots), and [`bots.ts`](../runtime/rpc/methods/bots.ts), [`bots-chats.ts`](../runtime/rpc/methods/bots-chats.ts) and [`bots-update.ts`](../runtime/rpc/methods/bots-update.ts) beside it. Some files here import helpers back from there |
| Mail between bots: sending, waking, outcomes                                             | [`orchestration/messaging`](../runtime/rpc/methods/orchestration/messaging) and [`runtime/orchestration`](../runtime/orchestration). The rules are here                                                                                                                             |
| Schedules, triggers and the state of an automation run                                   | [`src/main/automations`](../automations)                                                                                                                                                                                                                                            |
| Messages from Slack and other chat apps, and the replies to them                         | [`src/main/external-conversations`](../external-conversations)                                                                                                                                                                                                                      |
| Screens                                                                                  | [`renderer/src/components/bots`](../../renderer/src/components/bots). Nothing here imports Electron or the renderer. Clients mostly call `bots.*` methods, and hear changes sent by [`bot-change-notices.ts`](./core/bot-change-notices.ts)                                         |
| Types and rules that clients also need                                                   | [`src/shared/bots`](../../shared/bots)                                                                                                                                                                                                                                              |

## Main parts

| Part                                                                                                | Folder                  | Start reading at                                                       |
| --------------------------------------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------- |
| Bot records: create, change, delete                                                                 | `core/`                 | [`bot-controller.ts`](./core/bot-controller.ts)                        |
| Chats: find or create the right one, send into it                                                   | `chats/`                | [`bot-chat-session.ts`](./chats/bot-chat-session.ts)                   |
| Turn context: what the agent is told                                                                | `turns/`                | [`bot-turn-context.ts`](./turns/bot-turn-context.ts)                   |
| Automation runs: watch the turn, deliver the result                                                 | `runs/`                 | [`bot-run-results.ts`](./runs/bot-run-results.ts)                      |
| Items                                                                                               | `items/`                | [`bot-items-store.ts`](./items/bot-items-store.ts)                     |
| Database worker                                                                                     | `db-worker/`            | [`bots-db-worker-client.ts`](./db-worker/bots-db-worker-client.ts)     |
| Group rooms: several bots in one conversation                                                       | `groups/`               | [`bot-group-runtime.ts`](./groups/bot-group-runtime.ts)                |
| Sharing with teammates                                                                              | `team-share/`           | [`teammate-rules.ts`](./team-share/teammate-rules.ts)                  |
| Whom a turn acts for                                                                                | `access/`               | [`bot-request-asker.ts`](./access/bot-request-asker.ts)                |
| Tools: check, sign in, pass on calls                                                                | `tools/`, `tool-relay/` | [`bot-tools-host.ts`](./tools/bot-tools-host.ts)                       |
| Look around: a background run that only reads and suggests next steps                               | `look-around/`          | [`bot-look-around-runner.ts`](./look-around/bot-look-around-runner.ts) |
| Memory, and Tidy-up: a background run that drafts a tidier `MEMORY.md`, which Orca checks and saves | `soul-memory/`          | [`bot-memory-record.ts`](./soul-memory/bot-memory-record.ts)           |

## The life of one turn

1. **Something starts it.** Most ways end in a message to a chat session.
   - A person types in Orca. The chat engine takes the send. When code here has to send for someone, `runtimeBotChats` in `bot-chat-session.ts` finds or creates the chat.
   - An automation fires. [`bot-automation-launch.ts`](../automations/bot-automation-launch.ts) hands the run to [`bot-automation-sessions.ts`](./runs/bot-automation-sessions.ts), which picks a new chat, the Home Chat, a chosen chat or a group room.
   - A chat app message arrives. [`external-conversation-bots.ts`](../external-conversations/external-conversation-bots.ts) picks the chat, and [`external-conversation-chat-send.ts`](../external-conversations/external-conversation-chat-send.ts) sends into it.
   - Another bot writes. [`bot-request-send.ts`](../runtime/rpc/methods/orchestration/messaging/bot-request-send.ts) asks [`bot-request-policy.ts`](./requests/bot-request-policy.ts) whether the mail is allowed, then stores it. A question or handoff wakes the bot.
2. **Orca records whom the chat acts for**, meaning the person whose request its work counts as, usually before a new chat session is created, with `recordBotConversationActsFor`.
3. **The message is admitted.** [`bot-chat-delivery.ts`](./chats/bot-chat-delivery.ts) sends to a bot's own chats; group rooms have their own sender. It goes through [`send-agent-turn.ts`](../runtime/orchestration/turn-delivery/send-agent-turn.ts), which queues it if the chat is busy. A chat app message uses the same function, but asks to go into the running turn.
4. **The agent is told what it needs.** [`bot-preamble.ts`](./turns/bot-preamble.ts) builds the first instructions. For later turns, `bot-turn-context.ts` adds changes and short notes, such as an edited `SOUL.md`.
5. **The agent works.** Each launch gets its tool servers from [`session-mcp-launch.ts`](../mcp-servers/session-mcp-launch.ts). Calls to a tool with a saved sign-in go through [`bot-tool-relay.ts`](./tool-relay/bot-tool-relay.ts), which adds the sign-in outside the agent.
6. **It asks when it must.** An approval or question is an item in the chat's journal. A person answers in Orca, or in a chat app through [`external-conversation-answer.ts`](../external-conversations/external-conversation-answer.ts). A bot's own permission setting is read in [`bot-permission-mode.ts`](./bot-permission-mode.ts).
7. **The turn ends and is settled.** [`bot-turn-ended.ts`](./turns/bot-turn-ended.ts) closes a finished task chat, and has a handoff that got no answer settled. For an automation, [`bot-run-turn-watch.ts`](./runs/bot-run-turn-watch.ts) finds the run's own turn and `deliverBotRunResult` in `bot-run-results.ts` delivers its result, if there is one to post. Chat app replies leave through `external-conversations`.

### States, and who may change them

| Thing                                         | States                                                                                                          | Who writes them                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Message in the queue                          | `waiting`, `returned`                                                                                           | The chat engine                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Sent message                                  | `pending`, `accepted`, `rejected`, `unknown`                                                                    | The chat engine. `unknown` means Orca can't tell: treat it as neither sent nor failed                                                                                                                                                                                                                                                                                                                                                                |
| Turn                                          | `running`, `completed`, `interrupted`, `unverifiable`                                                           | The chat engine. `completed` does not mean success: read the [outcome](../../shared/agent-status/lifecycle/agent-turn-outcome.ts) too                                                                                                                                                                                                                                                                                                                |
| Approval or question                          | `pending`, then `resolved` or `cancelled`                                                                       | The chat engine. Only a pending one can be answered                                                                                                                                                                                                                                                                                                                                                                                                  |
| Automation run                                | `pending`, `dispatching`, `dispatched`, then `completed` or `dispatch_failed`; or one of the `skipped_*` states | `src/main/automations`, through [`run-writer.ts`](../automations/run-history/run-writer.ts). Code here only returns a result                                                                                                                                                                                                                                                                                                                         |
| Bot request (a question or a handoff of work) | Open (no outcome saved), then `answered`, `posted`, `unanswered` or `dropped`                                   | [`bot-request-answer.ts`](../runtime/rpc/methods/orchestration/messaging/bot-request-answer.ts) for answers and posts. For one left open: [`bot-request-outcome.ts`](../runtime/rpc/methods/orchestration/messaging/bot-request-outcome.ts) for a handoff, the [question reconciler](../runtime/orchestration/mailbox/questions/question-reconcile.ts) for a question. The first outcome stands, except that a later answer changes it to `answered` |
| Item                                          | `planned`, `working`, `waiting`, `needs_you`, `done`, `canceled`                                                | The bot, the owner, and Orca, each through its own calls on `BotItemsStore`                                                                                                                                                                                                                                                                                                                                                                          |

### After a crash or restart

- **Chats.** The chat engine works out which turns were cut. It continues them by itself only when the host's setting allows that. Then [`bot-chat-restart-wake.ts`](./chats/bot-chat-restart-wake.ts) closes finished chats and may wake idle ones that hold mail. If Orca can't tell which chats were cut, it wakes none.
- **Automation runs.** A run that Orca had not yet begun may be started again. Which one is decided in [`automation-restart-catch-up.ts`](../automations/dispatch/automation-restart-catch-up.ts). A `dispatching` run may already have reached its agent. For a run that was sent, [`runtime-bot-run-observer.ts`](../automations/observation/runtime-bot-run-observer.ts) finds the same message again and delivers its result.
- **Group rooms.** [`bot-group-recovery.ts`](./groups/bot-group-recovery.ts) resumes pending turns with the id already saved for each, so that none runs twice.
- **Items.** Mail an item still owes its chat is stored with the item. [`bot-items-runtime.ts`](./items/bot-items-runtime.ts) sends it after the start.
- **Chat app replies.** [`external-conversation-reply-recovery.ts`](../external-conversations/external-conversation-reply-recovery.ts) picks up unsent replies.

## Who may do what

- **The owner** may do everything, unless bots are turned off in their settings or by their team ([`bot-team-policy.ts`](./access/bot-team-policy.ts)).
- **A teammate** has `full`, `member`, `view`, `paused` or `none` access. `view` is a person on `viewOnlyShares`, never on `shares` by hand: whatever the bot's team would give them, they may read one page, and `VIEW_ONLY_METHODS` in [`rpc-caller-scope.ts`](../runtime/rpc/callers/rpc-caller-scope.ts) is all they may call. `accessOf` in [`bot-share-roles.ts`](./team-share/bot-share-roles.ts) is the one place that decides it. [`teammate-call-admission.ts`](./team-share/teammate-call-admission.ts) checks each call before its handler runs, and refuses a method that is not declared open to teammates.
- **The agent**, in a normal chat, runs with the owner's rights, whoever asked. [`owner-turn.ts`](../runtime/rpc/methods/bots/access/owner-turn.ts) refuses some changes unless people typed the request in Orca. [`member-turn.ts`](../runtime/rpc/methods/bots/access/member-turn.ts) refuses most bot changes in a turn written only by people whose team role is Member. Both stop mistakes, not a program that tries to get around them.

## The database

[`bots-db-worker-entry.ts`](./db-worker/bots-db-worker-entry.ts) runs all SQL for items and the work record, in a worker thread. The runtime makes the one client, in [`bot-work-stores.ts`](../runtime/agent-session/bots/bot-work-stores.ts). Other code calls the async stores and never opens these files. One worker writes; a second, read-only one may serve display reads while a write runs. Group rooms, bot requests and whom a chat acts for are elsewhere: in the orchestration database, used on the runtime's own thread. Bot records are in the profile's [persistence store](../persistence).

## What must stay true

- Edits to bot records run one at a time, or two creates could write the same home folder. Guard: `serialize` in `bot-controller.ts`. To edit from the current value, pass `update` a function, which reads the bot inside the queue.
- A create or delete is on disk before it is reported, or a crash could bring back a deleted bot. Guard: [`bot-controller-store.ts`](./core/bot-controller-store.ts).
- One person never gets two Home Chats with a bot. Guard: the locks in `bot-chat-session.ts`, held until the message is admitted.
- An item change and the mail it owes are saved in one transaction. Guard: [`bot-item-transactions.ts`](./items/bot-item-transactions.ts).
- A run never delivers the answer to another request. Guard: `bot-run-turn-watch.ts`.
- Whom a turn acts for comes from Orca's records, never from what the model says. Guard: `bot-request-asker.ts`.

## Traps

- **Starting a new worker after a database timeout.** The old write may still be running inside SQLite and may still land. The client waits for the old worker to end first.
- **Trusting the session id a command sends.** The agent can change it. Use `botOfToken` in [`bot-of-caller.ts`](./access/bot-of-caller.ts). A command without a token counts as the owner's.
- **Checking the teammate again in a handler.** The rule is decided once, at admission. Handlers use that answer, and ask again only after a long wait.
- **Treating item access as a wall.** [`bot-item-access.ts`](./items/bot-item-access.ts) picks only the default list. The owner's agents can still open any item they name. A teammate can open only the shared bot's.
- **Settling a question when the turn ends.** The agent may have passed it on and still be waiting. The question reconciler decides.
- **Refusing a bot request because of who it is for.** That travels as information only.
- **Adding a store method and stopping there.** The worker answers only calls listed in [`bot-items-ops.ts`](./items/bot-items-ops.ts) or [`bot-work-ops.ts`](./work/bot-work-ops.ts).

## To change X, start at Y

| Change                                            | Start at                                                                                                                                                                            |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where an automation's result can go               | [`bot-result-place.ts`](./runs/bot-result-place.ts) for chat apps on this computer and channel choice, then `bot-run-results.ts` for the delivery                                   |
| Whom a turn, a read or a piece of work counts for | `bot-request-asker.ts`, then [`bot-turn-for.ts`](./turns/bot-turn-for.ts) and [`bot-read-for.ts`](./turns/bot-read-for.ts)                                                          |
| Item statuses and questions                       | [`bot-items-edits.ts`](./items/bot-items-edits.ts) for the bot's changes, [`bot-items-owner.ts`](./items/bot-items-owner.ts) for the owner's, `bot-item-slack-*.ts` for Slack cards |
| What a group room sends its bots                  | [`bot-group-delivery.ts`](./groups/bot-group-delivery.ts), and [`bot-group-mention-handoffs.ts`](./groups/bot-group-mention-handoffs.ts) for one bot naming another                 |
| What a bot is told about how to work              | `bot-preamble.ts`. A running chat gets the new text through [`bot-turn-rules-update.ts`](./turns/bot-turn-rules-update.ts)                                                          |
