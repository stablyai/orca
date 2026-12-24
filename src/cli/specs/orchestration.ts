import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { LOCAL_COMMAND_FLAGS } from '../arguments/args'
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
    usage:
      'orca orchestration run-use --id <run_id> [--from <handle>] [--takeover-legacy] [--retry-request <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'from', 'takeover-legacy', 'retry-request'],
    identityFlagRoles: { from: 'caller' },
    notes: [
      'This binds the selected Run to you and unbinds you from every other Run you coordinate. To inspect a Run without changing its coordinator, use run-show --id <run_id>.',
      'A worker cannot bind its own or ancestor Run or use --takeover-legacy. --takeover-legacy must run in the live coordinator agent terminal it binds; it preserves existing worker assignments.'
    ]
  },
  {
    path: ['orchestration', 'run-current'],
    summary: 'Show the Run bound to this coordinator',
    usage: 'orca orchestration run-current [--from <handle>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'from'],
    identityFlagRoles: { from: 'caller' }
  },
  {
    path: ['orchestration', 'run-list'],
    summary: 'List lightweight orchestration Runs',
    usage: 'orca orchestration run-list [--limit <n>] [--cursor <cursor>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'limit', 'cursor']
  },
  {
    path: ['orchestration', 'run-show'],
    summary: 'Show one lightweight orchestration Run',
    usage: 'orca orchestration run-show --id <run_id> [--removed] [--cursor <cursor>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'removed', 'cursor']
  },
  {
    path: ['orchestration', 'eval'],
    summary: 'Replay recorded Dispatch observations against a local case suite',
    usage:
      'orca orchestration eval --suite <file> --observations <file> [--run <id> --task-id <id> --dispatch-id <id>] [--baseline <file> [--allow-cross-task]] [--json]',
    allowedFlags: [
      ...LOCAL_COMMAND_FLAGS,
      'suite',
      'observations',
      'baseline',
      'run',
      'task-id',
      'dispatch-id',
      'allow-cross-task'
    ],
    booleanFlags: ['allow-cross-task'],
    notes: [
      'Read local JSON files only. No commands run and no Tasks, Dispatches or dependencies change.',
      'Each case compares actual to expected by exact value and type. Missing observations and errors stay in the denominator.',
      'Pass all three IDs to select one capture from an array or check a single capture. A baseline is one other Dispatch of the same Task by default.',
      'Use --full for case inputs. Exit 0 means every case passed, 2 means failed or incomplete, 1 means invalid input.',
      'Use the same suiteId and inputs for both captures. workerOutcome records worker_done independently of acceptance.',
      'Suite example {"version":1,"suiteId":"demo","cases":[{"id":"a","input":{"x":0},"expected":false}]}',
      'Observations example {"version":1,"suiteId":"demo","runId":"run_demo","taskId":"task_demo","dispatchId":"ctx_demo","workerOutcome":"succeeded","observations":[{"id":"a","input":{"x":0},"actual":true}]}'
    ],
    examples: [
      'orca orchestration eval --suite cases.json --observations after.json --baseline before.json --full'
    ]
  },
  ORCHESTRATION_SEND_COMMAND_SPEC,
  {
    path: ['orchestration', 'check'],
    summary: "Check this agent's messages",
    usage:
      'orca orchestration check [--terminal <handle>] [--run <run_id>] [--dispatch <dispatch_id>] [--ack <delivery_id>] [--unread | --peek | --all] [--types <type,...>] [--format] [--wait] [--timeout-ms <n>] [--retry-request <id>] [--json]\n' +
      "  default: return the bound Run's oldest unread FIFO batch and mark it handled.\n" +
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
      '--types is the wake condition for --wait; a returned Delivery is always the whole FIFO batch, so it is never filtered by type. Without --wait it has no effect on consuming checks. Only --peek and --all filter their rows.',
      '--format renders the returned rows as local text only; it never writes to another terminal.',
      "A consuming check marks the batch it returns as handled, so the next check returns newer mail; no --ack is needed. Several --wait calls may wait on one inbox; waiting reserves nothing, listeners woken by the same arrival get the same Delivery, and --ack of a handled Delivery is a no-op. Consuming checks belong to the agent itself. A script that only watches the inbox must use --peek (including --peek --wait) and must never --ack, or it takes mail the agent never sees. If a check response was lost, rerun it with the --retry-request it printed to get the same batch. To find mail after losing context, run orca orchestration inbox --terminal <mailbox> --limit <n> --full and name the mailbox: run:<run_id> for a coordinator's bound Run, or dispatch:<dispatch_id> for a worker, including mail it read before it bound a helper Run.",
      'A worker that bound a helper Run still reads its live parent Dispatch with --dispatch <dispatch_id>. --dispatch and --run together are rejected. Do not pass dispatch:<id> as --terminal; that replaces the caller handle.'
    ]
  },
  {
    path: ['orchestration', 'reply'],
    summary: 'Reply to a message',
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
    usage:
      'orca orchestration inbox [--limit <n>] [--terminal <handle>] [--run <run_id>] [--full] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'limit', 'terminal', 'run', 'full'],
    identityFlagRoles: { terminal: 'target' },
    notes: [
      'Rows preview each body in 200 characters and keep only payload ids; --full prints them whole.',
      'With --json, result.messages[] uses from and optional to. The from field omits the dispatch: prefix. With --full --json, read from_handle and optional to_handle for the original handles.',
      'Without --terminal or --run it lists every mailbox on this Orca. --run <run_id> keeps all mail in that Run, including mail to its workers; --terminal run:<run_id> keeps only the coordinator mailbox.'
    ]
  },
  {
    path: ['orchestration', 'task-create'],
    summary: 'Create an orchestration task',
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
    usage:
      'orca orchestration dispatch-show --task <task_id> [--preamble] [--from <handle>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'task', 'preamble', 'from'],
    booleanFlags: ['preamble'],
    identityFlagRoles: { from: 'target' }
  },
  {
    path: ['orchestration', 'brief'],
    summary: 'Print the full dispatch brief (preamble and task) for a Dispatch',
    usage: 'orca orchestration brief --dispatch <dispatch_id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'dispatch']
  },
  {
    path: ['orchestration', 'ask'],
    summary: 'Ask the coordinator a question; Orca wakes you with the answer',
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
    usage:
      'orca orchestration reset (--all | --tasks | --messages) [--retry-request <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'all', 'tasks', 'messages', 'retry-request']
  }
]
