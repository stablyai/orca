# Messages: find the right agent, rename it, understand a mail warning, read your mail

## Find the agent

```text
ORCA worktree ps --json
ORCA terminal list --include-visual-layouts --json
ORCA agent list --json
```

- **By its work, or when one workspace has two of the same kind:** in `worktree ps`, each row of `agents[]` has the `prompt` it was given and the `address` to send to. It leaves out hidden workspaces, so a match can look like the only one: look for a second in `agent list`, which has them, with `title` and `lastAssistantMessage` but no prompt. For a terminal without `address`, use the `handle` of the terminal in `terminal list` whose `tabId` and `leafId` make up its `paneKey` (`<tabId>:<leafId>`).
- **By its tab's name:** match the tab `title` inside `visualLayouts` and send to the `handle` in that tab. A terminal's own `title` in `terminals[]` is set by its program or by hand, and can repeat the name you are looking for.
- **A chat by its name:** match `title` in `agent list` where `kind` is `chat`; chats are not in `terminal list`.
- **An ID that stopped working:** when `/clear` starts a new conversation, a terminal agent gets a new ID, in `agent list` once it has reported to Orca; its handle stays the same. A chat keeps its ID.

With `truncated: true` a second match can be missing: complete `worktree ps` and `terminal list` with `--limit <totalCount>`, narrow `agent list` with `--worktree <selector>`. If no agent or more than one fits, ask the user which one.

## Move this chat

Only when the user asks to move this conversation, run `ORCA chat move --worktree <selector> --json` in the local Codex or Claude chat. Choose an existing workspace from `ORCA worktree ps --json`. No session argument is accepted. A queued move waits for this turn to finish. End the reply without waiting or claiming success. Verify the workspace and default directory next turn.

## Rename

```text
ORCA chat rename --session <orca_session_id:id> --name '<name>' --json
ORCA terminal rename --terminal <handle> --title '<name>' --json
ORCA terminal set-pane-title --terminal <handle> --title '<name>' --json
```

A chat has no terminal handle, so only the first works on it. The second names a whole tab, the third one pane of a split tab.

## After you send

- A warning that starts with `Queued.` means the mail is stored and waits; sending again makes a second message. A `check` command in it is for that agent's own terminal; if you run it, you take its mail.
- A terminal opened through Orca's older SSH relay can read mail only while it works on a task or coordinates a run.
- `dispatch:<id>` is one task of a worker. After it has finished, a `status` (the default), `dispatch` or `handoff` can start the worker on a new task with your text as the job; a `question` does not. With `--delivery immediate`, or for a worker on a paired server, such a send is refused instead. If the worker is already on a newer task, ordinary mail goes into that one.

## Read your mail

- `ORCA orchestration check --peek --json` shows your unread mail and leaves it unread. Without `--peek`, `check` hands you the oldest batch and marks it handled.
- Other mail can come before your answer. The output shows the sender as `from`, with `--full` as `from_handle`. Only `--full` adds `thread_id`, the ID of the first message in the thread, normally your question.
