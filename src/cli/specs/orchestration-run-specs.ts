import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const ORCHESTRATION_RUN_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['orchestration', 'run-create'],
    summary: 'Create and bind a lightweight orchestration Run',
    rootHelp: { section: 'Orchestration', order: -2 },
    usage:
      'orca orchestration run-create --objective <text> [--shared] [--from <handle|bot:name>] [--retry-request <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'objective', 'shared', 'from', 'retry-request'],
    identityFlagRoles: { from: 'caller' },
    notes: [
      'A Run is a namespace and home inbox. It never schedules or places workers. worker-start --spec creates one when none is bound; use run-create for Task graphs or a new goal.',
      '--shared lets several coordinators join with run-use without replacing each other. Reports share one inbox: check consumes pending mail once, while check --all reads the common history.',
      'A scheduler outside an Orca terminal can use --from bot:<name> as a stable automation identity. It does not assume the identity of that bot’s chat. Select a workspace explicitly when starting workers.',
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
      'orca orchestration run-use --id <run_id> [--from <handle|bot:name>] [--takeover-legacy] [--retry-request <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'from', 'takeover-legacy', 'retry-request'],
    identityFlagRoles: { from: 'caller' },
    notes: [
      'For a shared Run, joins its coordinators without replacing the others or resetting mailbox delivery. For an ordinary Run, replaces the prior coordinator.',
      'If another terminal or chat held an ordinary Run, previousCoordinator names it with its liveness: live, exited, or unverifiable (its state is unknown). The Run moves to you in every case.',
      'A worker cannot bind its own or ancestor Run or use --takeover-legacy. --takeover-legacy must run in the live coordinator agent terminal it binds; it preserves existing worker assignments.'
    ]
  },
  {
    path: ['orchestration', 'run-grant-sender'],
    summary: 'Let a headless sender start workers in your Run',
    usage:
      'orca orchestration run-grant-sender --sender bot:<name> [--run <run_id>] [--from <handle|bot:name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'sender', 'run', 'from'],
    identityFlagRoles: { from: 'caller' },
    notes: [
      'The sender runs worker-start --from bot:<name> --run <run_id>, and follows up any finished worker in that Run with send, including workers you started. It never coordinates the Run: check does not hand it the Run inbox, and worker reports still reach you.',
      'The grant lapses when you stop coordinating the Run (run-use elsewhere, or another coordinator takes it over). Granting again replaces it.'
    ]
  },
  {
    path: ['orchestration', 'run-revoke-sender'],
    summary: "Revoke a headless sender's access to your Run",
    usage:
      'orca orchestration run-revoke-sender --sender bot:<name> [--run <run_id>] [--from <handle|bot:name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'sender', 'run', 'from'],
    identityFlagRoles: { from: 'caller' }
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
  }
]
