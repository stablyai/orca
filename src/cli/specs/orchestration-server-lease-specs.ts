import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const ORCHESTRATION_SERVER_LEASE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['orchestration', 'server-list'],
    summary: 'List paired servers with the lease on each',
    rootHelp: { section: 'Orchestration' },
    usage: 'orca orchestration server-list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      "A server running this Orca's work is probed every 10 s; live means it answered within ORCA_FEDERATION_LEASE_SUSPECT_MS (45 s), suspect means it did not.",
      'Silence alone never makes a server lost: lost needs ORCA_FEDERATION_EVIDENCE_COMMAND to report it gone, the user to run server-lost, or an away period longer than ORCA_FEDERATION_AWAY_MAX_MS (7 days). A re-pair or removal shows as a condition (peer_changed, unpaired) on a suspect lease.',
      'Only lost work resumes elsewhere by itself. A host away after a sleep notice, or a class=laptop host silent past ORCA_FEDERATION_LAPTOP_GRACE_MS (2 min), keeps its workers, since they may still run there; each Run with work there gets a notice naming server-lost.',
      'The evidence command prints {"verdict":"gone"|"present"|"unknown","facts":{...}}. gone means the server cannot come back with its state (volume gone, or node confirmed off and fenced); a pod its controller recreates on the same volume, or a server suspended on purpose, is present.',
      'It is asked only about hosts a registry scopes (pods) or, until a registry scopes any, whose name matches ORCA_FEDERATION_EVIDENCE_NAMES, so a laptop or server is never judged by it.',
      'A dispatch is restarted when its server answers from a restarted host or container, so its agent is gone unless something resumed it.'
    ]
  },
  {
    path: ['orchestration', 'server-lost'],
    summary: 'Mark a silent paired server lost so its work is re-placed',
    rootHelp: { section: 'Orchestration' },
    usage: 'orca orchestration server-lost --server <server> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'server'],
    notes: [
      'Use only once the server is known to be off (machine powered off, pod deleted and fenced): work still running there would run twice.',
      'It marks the whole host lost: every worker of this Orca there, of every Run and idle or not, is reported lost and resumes elsewhere from its newest archived turn, up to three tries. To recover one worker only, use worker-move --dispatch <id> --to <server> --lost.',
      'A server that answers again is live again; its dispatches report recovered, or zombie when they were already replaced.'
    ]
  },
  {
    path: ['orchestration', 'server-away'],
    summary: 'Expect a paired server to go away (sleep, planned downtime)',
    rootHelp: { section: 'Orchestration' },
    usage: 'orca orchestration server-away --server <server> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'server'],
    notes: [
      'When it falls silent it is away, not suspect: its work waits and nothing is re-placed. An answer brings it back; a reboot meanwhile reports its work restarted (server_resumed).',
      'The mark holds while the host still answers and covers its next away period only; server-back clears it.',
      'Away longer than ORCA_FEDERATION_AWAY_MAX_MS (7 days) becomes lost (away_ttl); a suspended pool member has no limit.'
    ]
  },
  {
    path: ['orchestration', 'server-back'],
    summary: 'Expect a paired server to stay up again, or rejoin one that left',
    rootHelp: { section: 'Orchestration', summary: 'Expect a paired server to stay up again' },
    usage: 'orca orchestration server-back --server <server> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'server'],
    notes: [
      'Ends an away period (and its time limit) or a leave; from then on its probes decide: an answer is live, silence is suspect.'
    ]
  },
  {
    path: ['orchestration', 'server-left'],
    summary: 'Remove a paired server from the fleet',
    rootHelp: { section: 'Orchestration' },
    usage: 'orca orchestration server-left --server <server> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'server'],
    notes: [
      'Refused while work there is not moved or abandoned (lease-resolve).',
      'A host that left stays left, even if it answers, until server-back; placement starts nothing there.'
    ]
  },
  {
    path: ['orchestration', 'lease-resolve'],
    summary: 'Settle a lost or restarted dispatch lease',
    rootHelp: { section: 'Orchestration' },
    usage:
      'orca orchestration lease-resolve --dispatch <dispatch_id> --resolution <replaced|resumed|moving|abandoned> [--replacement <dispatch_id>] [--operation <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'dispatch', 'resolution', 'replacement', 'operation'],
    notes: [
      'Compare-and-set: of two callers only one resolves a lease; the other gets resolved false.',
      'abandoned only stops watching: it does not stop the worker. Stop it on its server first (worker-stop), or it keeps running unwatched.',
      'moving marks a deliberate move before its stop, so no lost event follows, and prints its operation id; only --operation <that id> settles it as replaced or abandoned. resumed puts the lease back to live.'
    ]
  }
]
