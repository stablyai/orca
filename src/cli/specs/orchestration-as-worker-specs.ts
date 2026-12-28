import { LOCAL_COMMAND_FLAGS } from '../arguments/args'
import type { CommandSpec } from '../discovery/command-spec'

const NOTES = [
  "Runs with the credential Orca gave this worker's own process (ORCA_DISPATCH_CAPABILITY), never with your access to Orca: it can report on that one Dispatch and read and answer its mail, and Orca refuses it everything else.",
  'A sandbox that blocks Orca can let this one command out. Take a send, ask, check, reply or task-update command from the brief, add as-worker after orchestration, and run it alone, each text in single quotes, with ’ for an apostrophe and no backtick or $: those can keep it in the sandbox.'
]

function asWorker(verb: string, summary: string, flags: string[], usage: string): CommandSpec {
  return {
    path: ['orchestration', 'as-worker', verb],
    summary,
    usage: `orca orchestration as-worker ${verb} ${usage} [--json]`,
    allowedFlags: [...LOCAL_COMMAND_FLAGS, ...flags],
    booleanFlags: ['peek'],
    notes: NOTES
  }
}

/** No flag may name a recipient, a file to read or another Orca: these run outside their worker's sandbox. */
export const ORCHESTRATION_AS_WORKER_COMMAND_SPECS: CommandSpec[] = [
  asWorker(
    'send',
    'Report status, an escalation or worker_done to your coordinator',
    [
      'from',
      'type',
      'subject',
      'body',
      'task-id',
      'dispatch-id',
      'outcome',
      'files-modified',
      'report-path',
      'retry-request'
    ],
    '--subject <text> [--type <status|escalation> | --type worker_done --dispatch-id <id> --outcome <succeeded|failed>] [--body <text>] [--task-id <id>] [--files-modified <csv>] [--report-path <path>] [--retry-request <id>]'
  ),
  asWorker(
    'ask',
    'Ask your coordinator a question; the answer arrives as mail',
    ['from', 'question', 'options', 'retry-request'],
    '--question <text> [--options <csv>] [--retry-request <id>]'
  ),
  asWorker(
    'check',
    'Read the mail sent to you',
    ['terminal', 'dispatch', 'unread', 'peek', 'all', 'types', 'retry-request'],
    '[--unread | --peek | --all] [--types <type,...>] [--retry-request <id>]'
  ),
  asWorker(
    'reply',
    'Reply to a message sent to you',
    ['from', 'id', 'body', 'retry-request'],
    '--id <msg_id> --body <text> [--retry-request <id>]'
  ),
  asWorker(
    'task-update',
    'Record a progress note on your Dispatch',
    ['from', 'id', 'note', 'retry-request'],
    '--note <text> [--retry-request <id>]'
  ),
  asWorker(
    'request-show',
    'Ask whether a report whose reply was lost was recorded',
    ['request'],
    '--request <request_id>'
  )
]
