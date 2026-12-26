import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'

const HOST_NOTE =
  'Works on the running Orca on this computer, or on a paired server with --environment or --pairing-code.'
const HIDDEN_NOTE =
  'Values in agentDefaultEnv print as <hidden>. Arguments and launch commands print as Orca Settings shows them, so keep secrets out of those.'

export const SETTINGS_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['settings', 'get'],
    summary: 'Print the settings a host reports, or one of them',
    rootHelp: { section: 'Hosts', args: '[KEY]' },
    usage: 'orca settings get [KEY] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'key'],
    positionalArgs: ['key'],
    notes: [HOST_NOTE, 'KEY can name one entry, such as agentDefaultArgs.claude.', HIDDEN_NOTE],
    examples: [
      'orca settings get',
      'orca settings get agentDefaultArgs.claude',
      'orca settings get --environment server --json'
    ]
  },
  {
    path: ['settings', 'set'],
    destructive: true,
    summary: 'Change one setting on a host',
    rootHelp: { section: 'Hosts', args: 'KEY VALUE' },
    usage: 'orca settings set KEY VALUE [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'key', 'value'],
    positionalArgs: ['key', 'value'],
    notes: [
      'Agents: run this only when the user explicitly asks for it.',
      HOST_NOTE,
      `VALUE is JSON. Quote text twice: '"text"'.`,
      'One entry can be set alone, and the others stay: agentDefaultArgs.<agent>, agentDefaultEnv.<agent>.<NAME>, hostNotifications.<switch>, providerAccountOrder.<provider>, worktreeVisibilityDefaults.external. Any other setting takes its whole value.',
      'agentDefaultArgs.<agent> replaces all arguments of that agent, also the permission flag that settings get shows.',
      'workspaceCleanupPolicy can make Orca remove workspaces later by itself.',
      'Orca refuses some settings here, because only a person may change them in Orca Settings.',
      HIDDEN_NOTE
    ],
    examples: [
      'orca settings set compactWorktreeCards true',
      `orca settings set agentDefaultArgs.claude '"--verbose"'`,
      'orca settings set hostNotifications.terminalBell false --environment server --json'
    ]
  }
]
