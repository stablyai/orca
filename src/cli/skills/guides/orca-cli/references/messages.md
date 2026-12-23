# Messages: find the right agent, rename it, understand a mail warning, read your mail

## Find the agent

```text
ORCA worktree ps --json
ORCA terminal list --include-visual-layouts --json
ORCA agent list --json
```

- **By its work, or when one workspace has two of the same kind:** in `worktree ps`, each row of `agents[]` has the `prompt` it was given and the `address` to send to. If `address` is missing, find the terminal in `terminal list` whose `tabId` and `leafId` make up the row's `paneKey` (`<tabId>:<leafId>`), and use its `handle`.
- **By its tab's name:** match the tab `title` inside `visualLayouts` and send to the `handle` in that tab. A terminal's own `title` in `terminals[]` is what its program shows, and can repeat the name you are looking for.
- **A chat by its name:** match `title` in `agent list`; chats are not in `terminal list`.
- **An ID that stopped working:** `/clear` gives a terminal agent a new ID. Take the new one from `agent list`; its handle stays the same. A chat keeps its ID.

If no agent or more than one fits, ask the user which one; never send to a guess.

## Rename

```text
ORCA chat rename --session <orca_session_id:id> --name '<name>' --json
ORCA terminal rename --terminal <handle> --title '<name>' --json
ORCA terminal set-pane-title --terminal <handle> --title '<name>' --json
```

A chat has no terminal handle, so only the first works on it. The second names a whole tab, the third one pane of a split tab.

## After you send

- `recipient_delivery_held` means the mail is stored and waits until the agent can take it. Do not send it again. The `check` command in that warning is for the agent to run in its own terminal; if you run it, you take its mail.
- `dispatch:<id>` is a worker's address. If that worker has finished, your message starts it on a new task with your text as the job, so send there only when you want more work done.

## Read your mail

- `ORCA orchestration check --peek --format --json` shows your unread mail and leaves it unread. Without `--peek`, `check` hands you the oldest batch and marks it handled, so read all of it.
- Match an answer to your question by its thread, not by its subject; other mail can come first.
