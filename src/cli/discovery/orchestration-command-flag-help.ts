export const ORCHESTRATION_COMMAND_SCOPED_FLAG_HELP: Record<string, Record<string, string>> = {
  'orchestration check': {
    format: '--format               Also render the returned rows as local text'
  },
  'orchestration send': {
    to: '--to <address>         Recipient: run:<id>, dispatch:<id>, bot:<name>, @group, term_..., or orca_session_id:... (workers default to coordinator)',
    chat: '--chat <id|new>        With --to bot:<name>, choose a chat (default: Home Chat) or use new with --type handoff or question. For local sends from a group member chat, omit --chat. Orca refuses new there',
    agent:
      '--agent <agent>        With --to bot:<name> --chat new, start that chat on this agent without changing the bot default',
    model:
      '--model <id|default>   With --to bot:<name> --chat new, start that chat on this model without changing the bot default',
    effort:
      '--effort <level|default> With --to bot:<name> --chat new, start that chat with this reasoning effort without changing the bot default',
    item: '--item <n>             With --to bot:<name>, target the chat owning item <n> (local group requests stay in the group). With a finished dispatch, start a follow-up for it',
    for: '--for <message_id>     With --to dispatch:<id>, link the worker to a question you are directing it to answer',
    file: '--file <path>          With --to bot:<name> --item <n>, send this file too (repeatable; not with --type status)',
    on: '--on <server>          Mail a terminal, chat agent or bot:<name> on a paired Orca server (do not use --environment)',
    'on-client': '--on-client <computer> Mail a bot on a paired computer',
    run: '--run <run_id>         Run ID when not inferred from caller or recipient',
    subject: '--subject <text>       Message subject (required)',
    body: '--body <text>          Message body text',
    'body-file':
      '--body-file <path|->   Read message body from a file or stdin (avoids shell quoting)',
    type: '--type <type>          status (default, except --to bot:<name> without --on or --on-client, which needs an explicit --type handoff, question or status), dispatch, worker_done, merge_ready, escalation, handoff, decision_gate, or question',
    priority: '--priority <level>     Message priority: normal, high, or urgent',
    delivery:
      '--delivery <queue|immediate> Default: queue; immediate refuses busy, held, or settled local workers',
    'thread-id': '--thread-id <id>       Thread or parent message ID',
    payload:
      '--payload <json>       Raw structured payload JSON (prefer --task-id/--dispatch-id/--outcome)',
    'dispatch-capability': '--dispatch-capability <token> Dispatch capability token (legacy hosts)',
    outcome: '--outcome <result>     Required with --type worker_done: succeeded or failed'
  },
  'orchestration dispatch-show': {
    from: '--from <handle>        Coordinator handle the --preamble preview names (defaults to this chat or terminal)'
  },
  'orchestration worker-start': {
    for: '--for <message_id>     Link the worker to a question you are starting it to answer',
    'retry-of':
      '--retry-of <dispatch_id> Retry a failed Dispatch in its workspace unless --worktree or --terminal is set'
  },
  'orchestration run-show': {
    removed: '--removed              List the Tasks, Dispatches and workers removed from this Run',
    cursor: '--cursor <cursor>      Cursor printed by the previous page of removed work'
  },
  'orchestration worker-read': {
    cursor: '--cursor <cursor>      Opaque cursor returned by a previous worker-read page'
  },
  'orchestration worker-list': {
    cursor: '--cursor <cursor>      Opaque page cursor copied from nextCursor',
    'terminal-state':
      '--terminal-state <state> Terminal accounting filter: active, reclaimable, retained, release_pending, release_unknown, or released',
    'include-remote': '--include-remote      Include connected-server worker observations'
  },
  'orchestration task-create': {
    'task-title': '--task-title <text>  Concise title for the orchestration task',
    'display-name': '--display-name <text> UI label shown for dispatched worker rows'
  }
}
