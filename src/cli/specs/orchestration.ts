import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { ORCHESTRATION_SEND_COMMAND_SPEC } from './orchestration-send-spec'
import type { CommandSpec } from '../discovery/command-spec'
import {
  AGENT_MAIL_QUOTING_RULE,
  ORCHESTRATION_STATUS_RULE
} from '../../shared/orchestration/mailbox/agent-status-rule'
import { CANCELLED_TASK_RESULT } from '../../shared/orchestration/orchestration-task-cancellation'
import { ORCHESTRATION_GATE_COMMAND_SPECS } from './orchestration-gate-specs'
import { ORCHESTRATION_WORKER_COMMAND_SPECS } from './orchestration-worker-specs'

const REPLY_FLAGS = ['id', 'body', 'body-file', 'run', 'from', 'on', 'retry-request']

export const ORCHESTRATION_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['orchestration', 'run-create'],
    summary: 'Create and bind a lightweight orchestration Run',
    rootHelp: { section: 'Orchestration', order: -2 },
    usage:
      'orca orchestration run-create --objective <text> [--from <handle>] [--retry-request <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'objective', 'from', 'retry-request'],
    identityFlagRoles: { from: 'caller' },
    notes: [
      'A Run is a namespace and home inbox. It never schedules or places workers. worker-start --spec creates one when none is bound; use run-create for Task graphs or a new goal.',
      '--retry-request is only for exact recovery after an unknown mutation result.'
    ]
  },
  {
    path: ['orchestration', 'run-use'],
    summary: 'Resume coordinating a Run',
    rootHelp: {
      section: 'Orchestration',
      order: -2,
      summary: 'Resume coordinating a Run (workers never use this)'
    },
    usage:
      'orca orchestration run-use --id <run_id> [--from <handle>] [--takeover-legacy] [--retry-request <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'from', 'takeover-legacy', 'retry-request'],
    identityFlagRoles: { from: 'caller' },
    notes: [
      'If the Run has a saved handoff, the CLI reads it after binding. A failed read does not undo the binding. Retry only checkpoint show.',
      'This binds the selected Run to you and unbinds you from every other Run you coordinate. To inspect a Run without changing its coordinator, use run-show --id <run_id>.',
      'If another terminal or chat held the Run, previousCoordinator names it with its liveness: live, exited, or unverifiable (its state is unknown). The Run moves to you in every case.',
      'A worker cannot bind its own or ancestor Run or use --takeover-legacy. --takeover-legacy must run in the live coordinator agent terminal it binds; it preserves existing worker assignments.'
    ]
  },
  {
    path: ['orchestration', 'run-current'],
    summary: 'Show the Run bound to this coordinator',
    rootHelp: { section: 'Orchestration', order: -2, summary: "Show this coordinator's bound Run" },
    usage: 'orca orchestration run-current [--from <handle>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'from'],
    identityFlagRoles: { from: 'caller' }
  },
  {
    path: ['orchestration', 'run-list'],
    summary: 'List lightweight orchestration Runs',
    rootHelp: { section: 'Orchestration', order: -2 },
    usage: 'orca orchestration run-list [--limit <n>] [--cursor <cursor>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'limit', 'cursor']
  },
  {
    path: ['orchestration', 'run-show'],
    summary: 'Show one lightweight orchestration Run',
    rootHelp: { section: 'Orchestration', order: -2 },
    usage: 'orca orchestration run-show --id <run_id> [--removed] [--cursor <cursor>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'removed', 'cursor']
  },
  {
    path: ['orchestration', 'checkpoint', 'show'],
    summary: 'Read the saved Run handoff alongside the current state of its linked Task',
    usage:
      'orca orchestration checkpoint show --run <id> [--from <handle>] [--json] | orca orchestration checkpoint show --run <id> --claude-session <uuid>',
    allowedFlags: [...GLOBAL_FLAGS, 'run', 'from', 'claude-session'],
    identityFlagRoles: { from: 'caller' },
    notes: [
      'For an opt-in Claude Code SessionStart hook, --claude-session reads stdin and returns context only for compact or resume of that session. Omit --from, --full and --json.',
      'Saved notes are historical context. Verify current instructions and approval before acting.'
    ]
  },
  {
    path: ['orchestration', 'checkpoint', 'set'],
    summary: 'Replace the handoff for this Run if its revision still matches',
    usage:
      'orca orchestration checkpoint set --run <id> --if-revision <n> --note <text> [--task <id>] [--from <handle>] [--retry-request <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'run', 'if-revision', 'note', 'task', 'from', 'retry-request'],
    identityFlagRoles: { from: 'caller' },
    notes: [
      'Use revision 0 for the first note. If the revision changed, read the latest checkpoint before editing.',
      'Omitting --task removes the previous Task link. Only use --retry-request to recover the same write.'
    ]
  },
  {
    path: ['orchestration', 'checkpoint', 'history'],
    summary: 'Read the ten most recent handoffs for this Run',
    usage: 'orca orchestration checkpoint history --run <id> [--from <handle>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'run', 'from'],
    identityFlagRoles: { from: 'caller' }
  },
  ORCHESTRATION_SEND_COMMAND_SPEC,
  {
    path: ['orchestration', 'check'],
    summary: "Check this agent's messages",
    rootHelp: { section: 'Orchestration', order: -2, summary: 'Check the bound Run mailbox' },
    usage:
      'orca orchestration check [--terminal <handle>] [--run <run_id>] [--dispatch <dispatch_id>] [--ack <delivery_id>] [--unread | --peek | --all] [--types <type,...>] [--format] [--wait] [--timeout-ms <n>] [--retry-request <id>] [--json]\n' +
      "  default: return the bound Run's next batch of unread mail and mark it handled.\n" +
      '           Urgent mail fills the batch first, then high, then normal, oldest first\n' +
      '           within each; the batch is listed in arrival order.\n' +
      '  --ack: optional; acknowledges a batch from an older Orca that does not mark it.\n' +
      '  --peek: return only unread messages without marking them read.\n' +
      '  --all: return recent messages for the handle; does not mark read.\n' +
      '  --wait: block until a matching message arrives or --timeout-ms expires.\n' +
      '          Emits JSON keepalive lines to stderr every 15s so the caller can\n' +
      '          tell the process is alive. `_keepalive` is unrelated to heartbeat\n' +
      '          messages; `_heartbeat` remains as a deprecated compatibility alias.\n' +
      '          Filter with `jq "select(._keepalive|not)"` when merging streams.',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'terminal',
      'run',
      'dispatch',
      'ack',
      'unread',
      'peek',
      'all',
      'types',
      'format',
      'wait',
      'timeout-ms',
      'retry-request'
    ],
    booleanFlags: ['peek', 'format'],
    identityFlagRoles: { terminal: 'caller' },
    notes: [
      'Valid --types values: status, dispatch, worker_done, merge_ready, escalation, handoff, decision_gate, question, heartbeat.',
      'On Windows PowerShell, quote comma-separated type filters, e.g. --types "worker_done,escalation".',
      '--types is the wake condition for --wait; a returned Delivery is always the whole batch, so it is never filtered by type. Without --wait it has no effect on consuming checks. Only --peek and --all filter their rows.',
      '--format renders the returned rows as local text only; it never writes to another terminal.',
      "A consuming check marks the batch it returns as handled, so the next check returns mail still unread; no --ack is needed. That mail can be older than the last batch: with 50 normal messages and then one urgent in a Run or Dispatch mailbox, the first check returns normal 1-49 and the urgent one, and the next returns normal 50. Several --wait calls may wait on one inbox; waiting reserves nothing, listeners woken by the same arrival get the same Delivery, and --ack of a handled Delivery is a no-op. Consuming checks belong to the agent itself. A script that only watches the inbox must use --peek (including --peek --wait) and must never --ack, or it takes mail the agent never sees. If a check response was lost, rerun it with the --retry-request it printed to get the same batch. To find mail after losing context, run orca orchestration inbox --terminal <mailbox> --limit <n> --full and name the mailbox: run:<run_id> for a coordinator's bound Run, or dispatch:<dispatch_id> for a worker, including mail it read before it bound a helper Run.",
      'A worker that bound a helper Run still reads its live parent Dispatch with --dispatch <dispatch_id>. --dispatch and --run together are rejected. Do not pass dispatch:<id> as --terminal; that replaces the caller handle.'
    ]
  },
  {
    path: ['orchestration', 'reply'],
    summary: 'Reply to a message',
    rootHelp: { section: 'Orchestration', order: -1 },
    usage:
      'orca orchestration reply --id <msg_id> (--body <text> | --body-file <path|->) [--run <run_id>] [--from <handle>] [--retry-request <id>] [--json]',
    // --on is accepted only to refuse it with the fix; a reply finds its server by itself.
    allowedFlags: [...GLOBAL_FLAGS, ...REPLY_FLAGS],
    identityFlagRoles: { from: 'caller' },
    notes: [
      AGENT_MAIL_QUOTING_RULE,
      'A reply to mail from an agent on another server goes back to that server by itself; no flag is needed.'
    ]
  },
  {
    path: ['orchestration', 'inbox'],
    summary: 'Show messages across (or for) recipients',
    rootHelp: {
      section: 'Orchestration',
      order: -1,
      summary: 'Show messages across recipients, or one Run with --run'
    },
    usage:
      'orca orchestration inbox [--id <message_id>] [--limit <n>] [--terminal <handle>] [--run <run_id>] [--pending-questions] [--full] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'limit', 'terminal', 'run', 'pending-questions', 'full'],
    identityFlagRoles: { terminal: 'target' },
    notes: [
      '--id finds one message, however old it is; add --full for its whole text.',
      'Rows preview each body in 200 characters and keep only payload ids; --full prints them whole.',
      'With --json, result.messages[] uses from, optional to, and boolean handled. The from field omits the dispatch: prefix. With --full --json, read from_handle, optional to_handle, and SQLite integer read (0 or 1).',
      'Without --terminal or --run it lists every mailbox on this Orca. --run <run_id> keeps all mail in that Run, including mail to its workers; --terminal run:<run_id> keeps only the coordinator mailbox.',
      '--pending-questions keeps worker questions no one has answered, even after a check handled them. A worker question shows questionStatus (pending, answered or closed); askerTold means its worker was already told to decide itself, and a pending one still takes your reply.'
    ]
  },
  {
    path: ['orchestration', 'task-create'],
    summary: 'Create an orchestration task',
    rootHelp: { section: 'Orchestration', order: -1 },
    usage:
      'orca orchestration task-create (--spec <text> | --spec-file <path|->) [--task-title <text>] [--display-name <text>] [--deps <json_array>] [--parent <task_id>] [--run <run_id>] [--from <handle>] [--retry-request <id>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'spec',
      'spec-file',
      'task-title',
      'display-name',
      'deps',
      'parent',
      'run',
      'from',
      'retry-request'
    ],
    identityFlagRoles: { from: 'caller' }
  },
  {
    path: ['orchestration', 'task-list'],
    summary: 'List orchestration tasks',
    rootHelp: { section: 'Orchestration', order: -1 },
    usage:
      'orca orchestration task-list [--status <status>] [--ready] [--brief] [--run <run_id>] [--from <handle>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'status', 'ready', 'brief', 'run', 'from'],
    booleanFlags: ['brief'],
    identityFlagRoles: { from: 'caller' },
    notes: [
      'Rows show id, status, and title; --full adds each spec and result, where --brief collapses whitespace and caps each spec at 160 characters.'
    ]
  },
  {
    path: ['orchestration', 'task-update'],
    summary: 'Update a task status or passive worker note',
    rootHelp: { section: 'Orchestration', order: -1 },
    usage:
      'orca orchestration task-update [--id <task_id>] (--status <status> [--result <text>] | --note <text> | --note-file <path|->) [--run <run_id>] [--from <handle>] [--dispatch-capability <token>] [--retry-request <id>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'id',
      'status',
      'result',
      'note',
      'note-file',
      'run',
      'from',
      'dispatch-capability',
      'retry-request'
    ],
    identityFlagRoles: { from: 'caller' },
    notes: [
      ORCHESTRATION_STATUS_RULE,
      '--note (<= 500 chars, active workers only, omit --id) records passive progress on your active Dispatch without changing status; coordinators update --status with --id.',
      'Valid --status values: pending, ready, dispatched, completed, failed, blocked.',
      `To cancel a Task, stop or abandon its worker, then set --status failed --result ${CANCELLED_TASK_RESULT}; a later worker-start --retry-of reopens it.`
    ]
  },
  ...ORCHESTRATION_WORKER_COMMAND_SPECS,
  {
    path: ['orchestration', 'dispatch'],
    summary: 'Dispatch a task to a terminal',
    rootHelp: { section: 'Orchestration', order: -1 },
    usage:
      'orca orchestration dispatch --task <task_id> --to <handle> [--from <handle>] [--run <run_id>] [--inject] [--dry-run] [--return-preamble] [--retry-request <id>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'task',
      'to',
      'from',
      'run',
      'inject',
      'dry-run',
      'return-preamble',
      'retry-request'
    ],
    identityFlagRoles: { from: 'caller' }
  },
  {
    path: ['orchestration', 'request-show'],
    summary: 'Ask whether one orchestration mutation request already took effect',
    usage: 'orca orchestration request-show --request <request_id> [--on <server>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'request', 'on'],
    notes: [
      'Read-only: it never starts, retries, or settles anything, so it is safe to run after any lost response.',
      'completed means the mutation landed and --retry-request replays the recorded outcome instead of starting a second one. pending means the original mutation is still running or Orca restarted before recording its outcome; wait for a live original command, otherwise replay with --retry-request.',
      'absent means this runtime holds no receipt for that request under your caller identity: it never arrived, it failed before recording anything, or the receipt was pruned. Absent is not proof that nothing happened.',
      'A command about a worker on a paired server keeps its receipt on that server; --on <server> asks there.'
    ]
  },
  {
    path: ['orchestration', 'dispatch-show'],
    summary: 'Show dispatch context for a task',
    rootHelp: { section: 'Orchestration', order: -1 },
    usage:
      'orca orchestration dispatch-show --task <task_id> [--preamble] [--from <handle>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'task', 'preamble', 'from'],
    booleanFlags: ['preamble'],
    identityFlagRoles: { from: 'target' }
  },
  {
    path: ['orchestration', 'brief'],
    summary: 'Print the full dispatch brief (preamble and task) for a Dispatch',
    rootHelp: {
      section: 'Orchestration',
      order: -1,
      summary: 'Print the full dispatch brief for a Dispatch'
    },
    usage: 'orca orchestration brief --dispatch <dispatch_id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'dispatch']
  },
  {
    path: ['orchestration', 'ask'],
    summary: 'Ask the coordinator a question; Orca wakes you with the answer',
    rootHelp: { section: 'Orchestration', order: -2, summary: 'Ask the coordinator a question' },
    usage:
      'orca orchestration ask (--question <text> | --resume <message_id>) [--to <run:id>] [--run <run_id>] [--options <csv>] [--wait] [--timeout-ms <n>] [--from <handle>] [--retry-request <id>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'to',
      'run',
      'question',
      'resume',
      'dispatch-capability',
      'options',
      'wait',
      'timeout-ms',
      'from',
      'retry-request'
    ],
    identityFlagRoles: { from: 'caller' },
    notes: [
      'From a worker, a new question goes to its coordinator and ask returns at once: end your turn, and Orca wakes you with the answer as mail. A worker that already finished waits for the answer instead. --wait and --resume block until the answer instead; --timeout-ms accepts 1 to 1800000 ms per wait (default 600000 = 10 minutes, max 30 minutes), and a timeout leaves the question pending.'
    ]
  },
  ...ORCHESTRATION_GATE_COMMAND_SPECS,
  {
    path: ['orchestration', 'reset'],
    destructive: true,
    summary: 'Reset one explicit orchestration state scope',
    rootHelp: { section: 'Orchestration', summary: 'Reset orchestration state' },
    usage:
      'orca orchestration reset (--all | --tasks | --messages) [--retry-request <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'all', 'tasks', 'messages', 'retry-request']
  }
]
