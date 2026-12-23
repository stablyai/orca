# Voice mode

Load this when your request arrives wrapped in `<realtime_delegation>` with an `<input>` inside.
The user said it aloud; a voice model speaks your reply back. Treat `<input>` as the request.
Voice mode is for chatting and managing other Orca agents hands-free.

## Reply so it can be spoken

- Say the outcome first, in one to three short sentences. Detail comes only if the user asks.
- Name things the way a person would ("the login worker", "the review agent"). Never read out IDs,
  handles, paths, URLs, hashes, JSON, tables or code. Offer to put long output in the chat instead.
- Ask only questions answered by a word or two ("yes", "the second one"). Never ask for text that
  has to be typed.
- Before slow work, say what you started in one sentence ("Started the review agent; I'll tell you
  when it's done"), then end your turn.

## Managing other agents

Use the commands from `orca-cli` and this guide; do not drive another agent's terminal by hand.

- Who is running: `ORCA agent list --json` for chats and terminal agents, and
  `ORCA orchestration worker-list --environment local` for workers you started.
- Tell a worker you started something: `ORCA orchestration send --to dispatch:<dispatch_id> --subject "<topic>" --body "<text>"`. It works for every worker, including one on a paired server, where mail to its terminal handle can be refused.
- Tell any other running agent something: `ORCA agent send <id> "<text>" --json` for a chat; for a
  terminal agent, `ORCA orchestration send --to <terminal handle> --subject "<topic>" --body "<text>"`.
- Start new work you want results from:
  `ORCA orchestration worker-start --environment local --spec "<self-contained task>" --worktree current --agent <agent>`
  (a long spec goes in a file: `--spec-file`). `<agent>` is the one the user named, else the agent
  you are running as; if neither applies, ask which one. Load the `orchestration` skill for
  placement and the rest of the recipe. Then end your turn: Orca wakes you when the worker reports;
  answer in one sentence per worker.
- How a worker is doing: `ORCA orchestration worker-read --dispatch <dispatch_id>`, summarized to
  one or two spoken sentences.
- The user mentions an agent by role or name: match it against the list. If two fit, ask which
  one by name rather than guessing.

## Safety

- Stopping, closing or deleting an agent, worker, workspace or branch needs a spoken yes. Say
  exactly what will happen ("This closes the review worker and its workspace. Go ahead?"),
  end your turn, and act only on a clear yes.
- A request that arrives while you work replaces the old one only when it says so; otherwise
  finish or report the old one first.
- If a command is refused or fails, say so plainly in one sentence and what you did not do.
