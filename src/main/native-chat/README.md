# Native chat

The chat view for coding agents, on the host side. Two separate systems live here, and they share little beyond the look of the chat.

- **Chat sessions Orca runs itself**, called structured sessions. Orca starts the agent without a terminal, talks to it directly, and saves the chat in its own database.
- **The transcript side.** The agent runs in a terminal and writes its own log file (its transcript). This folder only reads that file so it can be shown as a chat. It has no saved send states, queue or recovery. What a person types there goes to the terminal, through a small queue in the window's memory ([`native-chat-pty-send-queue.ts`](../../renderer/src/components/native-chat/session/terminal/send/native-chat-pty-send-queue.ts)).

Everything below about sessions, delivery and holds is about the first system. "The transcript side" has its own section.

## The border

This folder owns:

- The session engine: creating, sending, delivering, stopping, closing and recovering a chat. It is [`StructuredAgentSessionHost`](./agent-session-wire/host/structured-agent-session-host.ts) and the folders beside it. There is no `src/main/agent-session`.
- The **journal**: the SQLite history of each chat, with its messages, sends, queue and turns.
- Reading, decoding and watching terminal transcripts.
- What belongs to a chat: attachments, rewind checkpoints, the model list, deletion.

This folder does not own:

- **The record and its lease** (which chat this is, and which process may run it): [`src/main/runtime/agent-session/records/`](../runtime/agent-session/records/agent-session-record-store.ts), with the lease changes in [`ownership/`](../runtime/agent-session/ownership/agent-session-lease-transitions.ts). The engine asks that store for each change.
- **Building the host at startup**: [`structured-agent-session-host-assembly.ts`](../runtime/agent-session/installation/structured-agent-session-host-assembly.ts) creates the adapters and the host, and joins them to the record store.
- **Types and pure rules shared with the window and the phone**: [`src/shared/agent-session/`](../../shared/agent-session/lifecycle/agent-session-record.ts).
- **The methods clients call**: [`src/main/runtime/rpc/methods/structured-sessions/`](../runtime/rpc/methods/structured-sessions/structured-agent-session.ts).
- **Speaking to one agent**: [`src/main/claude/structured/`](../claude/structured/claude-structured-session-adapter.ts), [`src/main/codex/structured/`](../codex/structured/session-lifecycle/codex-structured-session-adapter.ts), [`src/main/acp/`](../acp/session/acp-structured-session-adapter.ts), and others in their own agent's folder. Each implements [`StructuredAgentSessionAdapter`](./agent-session-wire/providers/structured-agent-session-adapter.ts).
- **The status of agents in terminals**: [`src/main/agent-hooks/`](../agent-hooks/README.md). **How chat looks**: [the chat style guide](../../../docs/styleguide/native-chat.md).

Short version: this folder decides what happens to a chat, `runtime/agent-session` stores who may run it, and the adapters talk to the agent.

## Main parts

| Part                         | Folder                         | Start reading at                                                                                                               |
| ---------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| Session engine               | `agent-session-wire/`          | [`structured-agent-session-host.ts`](./agent-session-wire/host/structured-agent-session-host.ts)                               |
| Delivery and queue           | `agent-session-wire/delivery/` | [`structured-agent-session-delivery-loop.ts`](./agent-session-wire/delivery/structured-agent-session-delivery-loop.ts)         |
| Recovery and continuing      | `agent-session-wire/recovery/` | [`structured-agent-session-restart-reconcile.ts`](./agent-session-wire/recovery/structured-agent-session-restart-reconcile.ts) |
| Journal                      | `agent-session-journal/`       | [`journal-sql-store.ts`](./agent-session-journal/store/journal-sql-store.ts)                                                   |
| Agent events to journal rows | `agent-session-timeline/`      | [`provider-timeline-assembler.ts`](./agent-session-timeline/provider-timeline-assembler.ts)                                    |
| File snapshots for rewind    | `checkpoints/`                 | [`rewind-checkpoint-service.ts`](./checkpoints/rewind-checkpoint-service.ts)                                                   |
| Model list                   | `agent-model-catalog/`         | [`agent-model-catalog-service.ts`](./agent-model-catalog/agent-model-catalog-service.ts)                                       |
| Deletion                     | `chat-deletion/`               | [`orca-chat-delete.ts`](./chat-deletion/orca-chat-delete.ts)                                                                   |
| Transcript side              | `transcript-*`                 | [`transcript-watch.ts`](./transcript-watch.ts)                                                                                 |

### Folders of the session engine

All inside `agent-session-wire/`.

| Folder             | Question it answers                                                               | Open first                                                                                                                                |
| ------------------ | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `acquisition/`     | How is a chat created, forked or attached, and how does it get its agent process? | [`structured-agent-session-attach-flow.ts`](./agent-session-wire/acquisition/structured-agent-session-attach-flow.ts)                     |
| `command-details/` | Which exact shell command may a chat's status show?                               | [`structured-command-detail-slots.ts`](./agent-session-wire/command-details/structured-command-detail-slots.ts)                           |
| `delivery/`        | When does a waiting message go to the agent, and what if that fails?              | [`structured-agent-session-delivery-loop.ts`](./agent-session-wire/delivery/structured-agent-session-delivery-loop.ts)                    |
| `host/`            | What holds the open chats and joins the other folders?                            | [`structured-agent-session-host.ts`](./agent-session-wire/host/structured-agent-session-host.ts)                                          |
| `journal-ingress/` | How do the agent's events get into the journal in order?                          | [`structured-agent-session-event-sink.ts`](./agent-session-wire/journal-ingress/structured-agent-session-event-sink.ts)                   |
| `observations/`    | What is the chat doing now, and what does its status row show?                    | [`structured-agent-session-status-feed.ts`](./agent-session-wire/observations/structured-agent-session-status-feed.ts)                    |
| `operations/`      | What happens when someone sends, stops, answers a prompt or changes an option?    | [`structured-agent-session-host-mutations.ts`](./agent-session-wire/operations/structured-agent-session-host-mutations.ts)                |
| `options/`         | Which model, effort and permission mode apply, and which can be picked?           | [`structured-agent-session-options-read.ts`](./agent-session-wire/options/structured-agent-session-options-read.ts)                       |
| `providers/`       | What must an agent's adapter be able to do?                                       | [`structured-agent-session-adapter.ts`](./agent-session-wire/providers/structured-agent-session-adapter.ts)                               |
| `publication/`     | How do open windows and phones get history and live updates?                      | [`structured-agent-session-client-delivery.ts`](./agent-session-wire/publication/subscribers/structured-agent-session-client-delivery.ts) |
| `recovery/`        | What goes on by itself after a restart, a crash or a usage limit?                 | [`structured-agent-session-restart-reconcile.ts`](./agent-session-wire/recovery/structured-agent-session-restart-reconcile.ts)            |
| `rewind/`          | How does a chat go back to an earlier message?                                    | [`structured-agent-session-rewind.ts`](./agent-session-wire/rewind/structured-agent-session-rewind.ts)                                    |
| `startup/`         | How is an agent started, tried again, or reported as failed?                      | [`structured-agent-session-start-attempts.ts`](./agent-session-wire/startup/structured-agent-session-start-attempts.ts)                   |
| `termination/`     | How does an agent stop or exit, and how is a chat closed?                         | [`structured-agent-session-conversation-lifetime.ts`](./agent-session-wire/termination/structured-agent-session-conversation-lifetime.ts) |

## The states, and who may change them

A chat has no single state. Four things have one each.

| What                                                                                               | States                                           | Changed by                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lease: which process may run the chat                                                              | `reserved`, `live`, `conflicted`, `released`     | The record store only, with the transitions in [`ownership/`](../runtime/agent-session/ownership/agent-session-lease-transitions.ts)                                                                                                                                                                                                                                                                      |
| Agent process, in memory only                                                                      | `starting`, `ready`, or none ("at rest")         | [`structured-agent-session-provider-child.ts`](./agent-session-wire/host/structured-agent-session-provider-child.ts). [`structured-agent-session-child-exit.ts`](./agent-session-wire/termination/structured-agent-session-child-exit.ts) removes it when it ends                                                                                                                                         |
| Send: one message on its way to the agent                                                          | `pending`, `accepted`, `rejected`, `unknown`     | The journal writer, in [`journal-domain-dispatch.ts`](./agent-session-journal/dispatch/journal-domain-dispatch.ts) and, on recovery, [`journal-domain-input-recovery.ts`](./agent-session-journal/input-order/journal-domain-input-recovery.ts)                                                                                                                                                           |
| Queued card: a message waiting its turn. `returned` means it came back and won't be sent by itself | `waiting`, `dispatched`, `returned`, `withdrawn` | The journal writer. Edits are in [`journal-domain-queue-command.ts`](./agent-session-journal/queued-messages/journal-domain-queue-command.ts), becoming a send in [`journal-domain-submission-admission.ts`](./agent-session-journal/journal-domain-submission-admission.ts), coming back in [`journal-domain-rejected-card.ts`](./agent-session-journal/queued-messages/journal-domain-rejected-card.ts) |

The lease carries a **fence**, a number that goes up each time ownership changes. Lease changes, sends and the agent's own events name their fence, and an older one is refused. Most edits of queued cards do not. `conflicted` is left from older builds, where a terminal could own the chat. After a restart, a lease that a process may still hold is `unreconciled`: nobody may write until the host has checked that process.

## The life of a chat

Work on one chat runs in its **lane**, a queue that runs one job at a time (`serialize` on the host).

1. **Create.** [`structured-agent-session-create.ts`](./agent-session-wire/acquisition/structured-agent-session-create.ts) saves the record and opens the journal. A chat created at rest has no agent process yet. The engine's own reveal and read calls don't start one.
2. **Send.** [`structured-agent-session-send-admission.ts`](./agent-session-wire/delivery/structured-agent-session-send-admission.ts) saves the message before anything is sent. The journal writer decides whether it becomes a send now or a queued card. The client picks the message ID, so repeating the same send returns the saved answer and does not send twice.
3. **Leave the queue.** [`structured-agent-session-queued-messages.ts`](./agent-session-wire/delivery/structured-agent-session-queued-messages.ts) turns waiting cards that nothing holds into sends.
4. **Start the agent, if there is none.** For a send, the delivery loop calls [`structured-agent-session-agent-start.ts`](./agent-session-wire/startup/structured-agent-session-agent-start.ts). The lease goes to `reserved` before the process starts, in [`structured-agent-session-attach-flow.ts`](./agent-session-wire/acquisition/structured-agent-session-attach-flow.ts). It goes to `live` once the process has proven itself, in [`structured-agent-session-acquisition.ts`](./agent-session-wire/acquisition/structured-agent-session-acquisition.ts).
5. **Hand over**, which means Orca begins giving the message to the agent. [`structured-agent-session-handover.ts`](./agent-session-wire/delivery/structured-agent-session-handover.ts) first records that the message is being handed over, then calls the adapter. The answer is `accepted`, `rejected` (proven not delivered), `unknown`, or "admitted", which stays `pending` until the agent confirms it.
6. **Settle a late or lost answer.** [`structured-agent-session-late-dispatch.ts`](./agent-session-wire/operations/structured-agent-session-late-dispatch.ts) applies an answer that comes later. If a ready agent ends first, the send becomes `unknown`, and Orca never sends it again by itself. If the agent never finished starting, the send is `rejected`, and its text may be kept as a card. Only proof that the message never ran puts a queued card back. `accepted` and `rejected` are final.
7. **A client that lost the host's reply** asks `agentSession.sendRecorded`, in [`structured-agent-session-send-recorded.ts`](../runtime/rpc/methods/structured-sessions/history/structured-agent-session-send-recorded.ts). It can also close the ID, so a copy that arrives late is refused.
8. **Stop.** [`structured-agent-session-chat-stop.ts`](./agent-session-wire/operations/structured-agent-session-chat-stop.ts) records the Stop and takes back sends not yet handed over, in one write. Then it interrupts the turn or ends the agent. If its end cannot be proven, the chat says so and keeps the process.
9. **Rest and resume.** [`structured-agent-session-idle-sweep.ts`](./agent-session-wire/termination/structured-agent-session-idle-sweep.ts) ends quiet agents. Closing a chat goes through [`structured-agent-session-conversation-lifetime.ts`](./agent-session-wire/termination/structured-agent-session-conversation-lifetime.ts). The history stays, and the next send starts an agent on the same conversation.
10. **Delete.** [`deleteOrcaChat`](./chat-deletion/orca-chat-delete.ts) refuses some chats, such as a worker chat whose own task is still open. Otherwise it stops the chat and has the record store replace it with a deletion mark, so its ID is never used again. The agent's own transcript stays on disk.

### After an app or host restart

1. The host checks the leases that a process may still hold. [`agent-session-lease-adjudication.ts`](../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication.ts) frees it if the old process is proven dead, or if no process was ever recorded. If that process is alive or cannot be checked, the chat goes to recovery.
2. [`structured-agent-session-recovery-resolution.ts`](./agent-session-wire/recovery/structured-agent-session-recovery-resolution.ts) settles recovery. It never takes back a process whose pipes are lost. On macOS and Linux it stops one it has verified, on Windows it never signals it. It may then free the lease without proof of death, but not a `conflicted` one. The next agent starts with a higher fence.
3. [`structured-agent-session-conversation-open.ts`](./agent-session-wire/host/structured-agent-session-conversation-open.ts) settles sends as it opens the chat. One that was handed over but never answered becomes `unknown`. One that was never handed over is `rejected`, and its text is kept as a waiting card where [`journal-unsent-send-hold.ts`](./agent-session-journal/queued-messages/journal-unsent-send-hold.ts) allows it.
4. Some agents keep running in the terminal daemon while the app is closed. [`structured-agent-session-kept-reattaches.ts`](./agent-session-wire/delivery/structured-agent-session-kept-reattaches.ts) connects to them again. A send already handed over to such an agent is not marked `unknown` for that.
5. Work that the restart cut off can be continued by [`structured-agent-session-restart-resume-host.ts`](./agent-session-wire/recovery/structured-agent-session-restart-resume-host.ts). This sends a new message from Orca. It does not send the old one again.

### Holds

A hold keeps a queued card from being sent by itself. The card stays visible. There are two kinds.

- **A pause.** A Stop, a failed turn, a `/clear`, a close or a restart holds back waiting cards. It is not a gate for the whole queue: which cards it holds is decided per card. It is worked out from marks in the journal by [`queued-message-pause.ts`](./agent-session-journal/queued-messages/queued-message-pause.ts), not stored as a flag. It ends when the person presses Resume ([`structured-agent-session-queued-resume.ts`](./agent-session-wire/delivery/structured-agent-session-queued-resume.ts)) or when a later turn is accepted; for some pauses that must be a person's turn. Orca can lift some pauses itself, such as a restart's, with `liftStructuredQueueRestartHold` in [`structured-agent-session-queued-pause.ts`](./agent-session-wire/delivery/structured-agent-session-queued-pause.ts).
- **A hold on one card** (`holdReason`), for example after its send failed. The journal writer sets it. Sending the card explicitly releases it, Resume does not.

## The transcript side

For chats on this computer the window enters through [`src/main/ipc/native-chat.ts`](../ipc/native-chat.ts). For chats on another host, and for other clients, the way in is [`native-chat.ts`](../runtime/rpc/methods/native-chat/native-chat.ts) in the RPC methods. [`session-file-resolver.ts`](./session-file-resolver.ts) finds the file, [`transcript-tail-reader.ts`](./transcript-tail-reader.ts) reads its end, [`transcript-line-decoder-for-agent.ts`](./transcript-decoding/transcript-line-decoder-for-agent.ts) picks the decoder for the agent, and `transcript-watch.ts` follows changes. It never writes to the file. OpenCode keeps a database instead of a file, read by [`transcript-opencode.ts`](./transcript-history/opencode/transcript-opencode.ts). The two systems share these decoders: a structured session uses them to import an older conversation ([`journal-legacy-import.ts`](./agent-session-journal/history-import/journal-legacy-import.ts)).

## Rules a change must not break

- One owner per chat. An expired lease is not proof of death and never lets in a second owner. Guard: `agent-session-lease-adjudication.ts`.
- Record the handover before calling the agent. A crash must leave doubt, never a false "not sent". Guard: `structured-agent-session-handover.ts`.
- Never send an `unknown` message again. Guard: `isQueuedAgentJournalSubmission` in [`agent-session-queued-submission.ts`](../../shared/agent-session/requests/agent-session-queued-submission.ts), which lets only messages never handed over be sent.
- All journal changes go through its one writer, which checks the fence where the change names one. Guards: [`journal-sql-owner.ts`](./agent-session-journal/journal-sql-owner.ts) and [`journal-write-guards.ts`](./agent-session-journal/writing/journal-write-guards.ts).
- Settle old sends while opening the chat. Guard: `structured-agent-session-conversation-open.ts`.

Traps:

- Calling `serialize` for a chat from inside its own lane. The lane is not reentrant, so the call waits for itself.
- Waiting for the agent inside the lane. Stop and new sends would wait too. The delivery loop waits outside it.
- Marking a send `unknown` because it took long. For an ordinary send, time proves nothing. It needs a fact, such as the agent ending ([`journal-dispatch-doubt-reasons.ts`](./agent-session-journal/projection/journal-dispatch-doubt-reasons.ts)).
- Treating "could not check the process" as dead. Two agents could then run one conversation. Only recovery may go on without proof, by the rules above.
- Using one fence for everything. Conversation writes use the record's fence, and writes from the agent use the fence its process started with (`structured-agent-session-provider-child.ts`).
- Reading `agentSession.hold` and `agentSession.release` as queue holds. They [don't change the queue](../runtime/rpc/methods/structured-sessions/conversation/structured-agent-session-hold.ts).
- Treating a missing transcript file as an empty chat. The agent may not have written it yet.

## To change X, start at Y

- **How a terminal agent's messages show in chat:** its decoder in [`transcript-decoding/`](./transcript-decoding/transcript-line-decoders-codex.ts), or `transcript-opencode.ts` for OpenCode.
- **When a queued message is sent or held:** `queued-message-pause.ts` for the rule, then `structured-agent-session-queued-messages.ts`.
- **What happens at a usage limit or an account switch:** [`structured-agent-session-usage-limit-continue.ts`](./agent-session-wire/recovery/structured-agent-session-usage-limit-continue.ts), then [`structured-agent-session-manual-account-move.ts`](./agent-session-wire/host/structured-agent-session-manual-account-move.ts).
- **Rewind and its file snapshots:** [`structured-agent-session-rewind.ts`](./agent-session-wire/rewind/structured-agent-session-rewind.ts) for the chat, `rewind-checkpoint-service.ts` for the files.
- **Add an agent, or change how one is started:** [`structured-agent-runtime-registrations.ts`](../runtime/agent-session/installation/structured-agent-runtime-registrations.ts), then that agent's adapter.
