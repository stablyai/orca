# Messaging and gates

Handle a whole `check` batch before the next `check`.

Groups (`@all`, `@idle`, `@codex`, ...) reach the live workers of your Run;
`@worktree:<id>` also reaches coordinators in that workspace. Use groups only
for deliberate fan-out.

Topic routing uses `@topic:<name>` over the same durable Dispatch mailboxes
(nested coordinators receive parent-Run topic mail in their child Run mailbox,
matching other Run groups). Declare per-Task publish/subscribe grants first;
publishing to `@topic:<name>` requires the sender's active Dispatch Task to list
`<name>` in `publishes`, and delivers only to live Dispatches in the same Run
whose Tasks list `<name>` in `subscribes`:

```text
ORCA orchestration topic-set --environment local --task <task_id> --publishes '["findings"]' --subscribes '[]'
ORCA orchestration topic-show --environment local --task <task_id>
ORCA orchestration send --to @topic:findings --subject 'Findings ready' --body '<summary>'
```

Topic names start with a lowercase letter or digit and use 1-128 lowercase
letters, digits, dots, underscores, slashes, or hyphens. On Windows PowerShell,
quote `@topic:<name>` (for example `--to "@topic:findings"`).

To reach an agent on a paired server, use `send --on <server>`; a reply to mail
from another server needs no flag. See
[Placement and remote execution](placement-and-remote.md).
