import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

const ACCOUNT =
  "Acts as the Google account connected on this host. Use --account when there are several; a bot needs its owner's Google access."
const TAB =
  'A spreadsheet is its id or link. A link selects its gid tab; --tab overrides it. Otherwise the first tab is used.'
const flags = (...names: string[]) => [...CLI_GLOBAL_FLAGS, 'account', 'ref', ...names]

export const GOOGLE_SHEETS_EDIT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['sheets', 'clear'],
    destructive: true,
    summary: 'Clear cell values while keeping formatting and validation',
    usage: 'orca sheets clear <sheet> --range <A1:F50> [--tab <name>] [--account <email>] [--json]',
    allowedFlags: flags('tab', 'range'),
    valueFlags: ['tab'],
    positionalArgs: ['ref'],
    notes: [
      ACCOUNT,
      TAB,
      'Give a bounded cell range without a tab prefix. Values and formulas are removed; cell formatting and data validation remain.'
    ],
    examples: ['orca sheets clear <sheet> --tab Import --range A2:F500']
  }
]
