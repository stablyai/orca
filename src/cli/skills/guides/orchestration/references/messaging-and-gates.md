# Messaging and gates

Handle a whole `check` batch before the next `check`.

Groups (`@all`, `@idle`, `@codex`, ...) reach the live workers of your Run;
`@worktree:<id>` also reaches coordinators in that workspace. Use groups only
for deliberate fan-out.

To reach an agent on a paired server, use `send --on <server>`; a reply to mail
from another server needs no flag. See
[Placement and remote execution](placement-and-remote.md).

## Follow up or interrupt

Use `ORCA orchestration send --to dispatch:<dispatch_id> --subject '<clear task title>' --body '<message>'`.

A finished or closed worker you started in this Run can take direct follow-up
work too—locally or on a paired server advertising
`orchestration.remote-owned-workers.v1`—instead of starting a second worker
with `worker-start`: Orca continues it in place or reopens its saved
conversation/thread as a follow-up Task that reports with `worker_done` (do
not pass `--on` for a Dispatch follow-up). Use the default `--type status`
(or `dispatch`/`handoff`), not `--type question` (which refuses finished
workers); the `--subject` becomes the follow-up task title, and the receipt
reports `follow_up`, `reopened`, or `started_fresh`. Find a finished worker's
`dispatch:<dispatch_id>` from `ORCA orchestration worker-list`, its Item link,
or a bot's `ORCA bot work list`; if its Item is closed or no longer listed,
check `ORCA bot item list --all` then `ORCA bot item show <n>` (do not scan
unrelated Items). Only the chat coordinating that Run can send follow-ups to
its finished worker; if `send` refuses with `consumer_fenced` (started from
another chat) or if a legacy paired-server attachment refuses with
`dispatch_inactive`, start a new worker in its workspace with
`worker-start --worktree <selector>` (adding `--on <server>` on a paired
server; open the `placement-and-remote` reference first). In the same chat,
`send` without `--item` continues a finished worker even when it belonged to
an earlier Item; pass `--item <n>` only for a local finished worker that has
no Item or already belongs to open Item `<n>` (never pass `--item` to a
paired-server worker, and do not rebind a worker to a different Item—omit
`--item`, or reopen its completed Item with
`ORCA bot item set <n> --status in-progress`, asking first if your owner
canceled it). Only a worker you started counts; unrelated work, an
independent/blind review, an explicit fresh start, and parallel work each get
a new worker (the same folder alone is not a continuation).
Add `--interrupt` to stop a running worker's current turn and make the message
the next input. Check the receipt; if the worker couldn't be interrupted, it
gets normal mail.

## Bot mail

Bots: status never wakes. A bot's `--type status` to another bot or to its
own other chat goes on an item, and the other bot reads it there. To answer a
bot waiting on you, use `ORCA orchestration reply --id <message_id>`; to make
one act, send `--type question` or `--type handoff`. While that bot waits on
your answer to its question or handoff (24 hours, or until its item closes),
a status to it is refused: reply to it instead. A reply can follow an earlier
acceptance, and each reply wakes the asker.
