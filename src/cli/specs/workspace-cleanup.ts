import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'

const HOST_NOTE =
  'Runs on the Orca that owns the repos: this computer by default, or a paired server with --environment or --pairing-code.'
const RULES_UNCHANGED_NOTE =
  'Rules are changed in Orca settings or `orca workspace cleanup rules set`; this command never changes them.'

const USER_ASKED_NOTE = 'Agents: run this only when the user explicitly asks for it.'

export const WORKSPACE_CLEANUP_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['workspace', 'cleanup', 'rules'],
    destructive: false,
    summary: 'Read the host-wide automatic cleanup rules',
    rootHelp: {
      section: 'Workspace Cleanup',
      order: 1,
      summary: 'Read host-wide cleanup rules; rules set toggles one rule'
    },
    usage: 'orca workspace cleanup rules [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [HOST_NOTE, 'Read-only. Project-specific cleanup overrides still apply.'],
    examples: [
      'orca workspace cleanup rules',
      'orca workspace cleanup rules --environment server --json'
    ]
  },
  {
    path: ['workspace', 'cleanup', 'rules', 'set'],
    destructive: true,
    summary: 'Turn one host-wide automatic cleanup rule on or off',
    usage: 'orca workspace cleanup rules set --rule <rule> --on|--off [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'rule', 'on', 'off'],
    booleanFlags: ['on', 'off'],
    notes: [
      USER_ASKED_NOTE,
      HOST_NOTE,
      'Rules: bot-workspaces, merged, unchanged, inactive, automation-runs, orchestration-workers. Pass exactly one bare --on or --off.',
      'Changes only the selected enabled flag; keeps age thresholds, actions, keep-when protections and project overrides. The host requires settings-write permission.',
      'Saving may schedule automatic cleanup under the enabled rules. Saving does not immediately remove a selection, and turning a rule off does not undo removals or cancel an already-running deletion.',
      'Refuses to save if the target host or its cleanup rules changed after reading them, or if a cleanup pass blocks saving. If a request is not saved or times out, read the rules again before retrying.'
    ],
    examples: [
      'orca workspace cleanup rules set --rule bot-workspaces --off',
      'orca workspace cleanup rules set --rule merged --on --environment server --json'
    ]
  },
  {
    path: ['workspace', 'cleanup', 'preview'],
    summary: 'Show what the cleanup rules would remove now, and why the rest stay',
    rootHelp: {
      section: 'Workspace Cleanup',
      summary: 'Show what the cleanup rules would remove now'
    },
    usage: 'orca workspace cleanup preview [--explain] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'explain'],
    booleanFlags: ['explain'],
    notes: [
      HOST_NOTE,
      RULES_UNCHANGED_NOTE,
      'Removes nothing. Default text output hides main workspaces, folder projects and projects with cleanup off. --json and --explain include all rows returned by the host.',
      '--explain shows the result of each rule for kept workspaces. With --json, look for ruleChecks on each kept row.'
    ],
    examples: ['orca workspace cleanup preview', 'orca workspace cleanup preview --explain --json']
  },
  {
    path: ['workspace', 'cleanup', 'run'],
    destructive: true,
    summary: 'Run the cleanup rules now and print what was removed, kept and failed',
    rootHelp: { section: 'Workspace Cleanup', summary: 'Run the cleanup rules now' },
    usage: 'orca workspace cleanup run [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      USER_ASKED_NOTE,
      HOST_NOTE,
      RULES_UNCHANGED_NOTE,
      'Each workspace is checked again right before it is removed, and nothing is forced. If a run is already going, this waits for it and prints its result.',
      'Even with all workspace rules off, cleanup can permanently delete chats from previously deleted workspaces. Check the chat history settings on the target host.'
    ],
    examples: ['orca workspace cleanup run', 'orca workspace cleanup run --json']
  },
  {
    path: ['workspace', 'cleanup', 'report'],
    summary: 'Show the last cleanup runs and when the next one is due',
    rootHelp: { section: 'Workspace Cleanup', summary: 'Show the last cleanup runs' },
    usage: 'orca workspace cleanup report [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [HOST_NOTE, RULES_UNCHANGED_NOTE],
    examples: ['orca workspace cleanup report', 'orca workspace cleanup report --json']
  }
]
