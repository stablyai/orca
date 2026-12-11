# Messaging and gates

Handle a whole `check` batch before the next `check`.

Groups (`@all`, `@idle`, `@codex`, ...) reach the live workers of your Run;
`@worktree:<id>` also reaches coordinators in that workspace. Use groups only
for deliberate fan-out.

To reach an agent on a paired server, use `send --on <server>`; a reply to mail
from another server needs no flag. See
[Placement and remote execution](placement-and-remote.md).

## Decision gates

`gate-resolve` answers a pending decision gate. Only the caller bound as that
Run's coordinator may resolve it: the terminal or session that created the Run
with `run-create`, or the one that resumed it with `run-use --id <run_id>`.
`gate-resolve` does not take `--run`; it uses the caller's Run binding. An
unbound caller, including a worker of that Run, is refused with `run_required`
and the gate stays pending. A worker of that Run cannot resolve its gates.

The desktop window has no separate gate-resolve command. A call from that
window, or from a person's paired device that is not an agent CLI, is recorded
as `board` only when that caller is the bound coordinator. A CLI coordinator is
`terminal`, or `dispatch` when that caller also has an active worker Dispatch.

`gate-list --json` reports `resolvedBy` and `resolvedAt` in the brief view.
`gate-list --full --json` returns `resolved_by`
(`{ kind, handle, dispatch_id, run_id }`) and `resolved_at`. A gate stored
before resolvers existed has `resolved_by` null and still lists.
