import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

const ACCOUNT =
  "Acts as the Google account connected on this host. Use --account when there are several; a bot needs its owner's Google access."
const TAB =
  'A spreadsheet is its id or link. A link selects its gid tab; --tab overrides it. Otherwise the first tab is used.'
const flags = (...names: string[]) => [...CLI_GLOBAL_FLAGS, 'account', 'ref', ...names]

export const GOOGLE_SHEETS_EDIT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['sheets', 'sort'],
    destructive: true,
    summary: 'Sort a bounded cell range by an absolute column letter',
    usage:
      'orca sheets sort <sheet> --range <A2:F50> --column <B> [--order <asc|desc>] [--tab <name>] [--account <email>] [--json]',
    allowedFlags: flags('tab', 'range', 'column', 'order'),
    valueFlags: ['tab'],
    positionalArgs: ['ref'],
    notes: [
      ACCOUNT,
      TAB,
      'Sorts ascending by default. The column must be inside the range and the range must fit the tab. Include every column belonging to each record; leave the header row outside the range. Cells outside the range stay in place.'
    ],
    examples: ['orca sheets sort <sheet> --tab Sales --range A2:F50 --column D --order desc']
  },
  {
    path: ['sheets', 'delete'],
    destructive: true,
    summary: 'Delete whole rows or columns and shift the remaining cells',
    usage:
      'orca sheets delete <sheet> --axis <rows|columns> --start <n> --count <n> [--tab <name>] [--account <email>] [--json]',
    allowedFlags: flags('tab', 'axis', 'start', 'count'),
    valueFlags: ['tab'],
    positionalArgs: ['ref'],
    notes: [
      ACCOUNT,
      TAB,
      'Start is one-based (column A is 1). Removes these rows/columns, including their contents. The range must fit the tab, and at least one row and one column must remain. Use sheets clear to keep the grid and formatting.'
    ],
    examples: ['orca sheets delete <sheet> --tab Data --axis rows --start 2 --count 5']
  },
  {
    path: ['sheets', 'insert'],
    summary: 'Insert whole rows or columns and shift existing cells',
    usage:
      'orca sheets insert <sheet> --axis <rows|columns> --start <n> --count <n> [--tab <name>] [--account <email>] [--json]',
    allowedFlags: flags('tab', 'axis', 'start', 'count'),
    valueFlags: ['tab'],
    positionalArgs: ['ref'],
    notes: [
      ACCOUNT,
      TAB,
      'Start is one-based (column A is 1). Insert before that position, or one past the last position to append. New rows/columns inherit formatting from the preceding position, or the following one at position 1.'
    ],
    examples: ['orca sheets insert <sheet> --tab Data --axis rows --start 2 --count 5']
  },
  {
    path: ['sheets', 'tab-delete'],
    destructive: true,
    summary: 'Delete a named tab while retaining at least one tab',
    usage: 'orca sheets tab-delete <sheet> --tab <name> [--account <email>] [--json]',
    allowedFlags: flags('tab'),
    valueFlags: ['tab'],
    positionalArgs: ['ref'],
    notes: [
      ACCOUNT,
      'Requires an explicit --tab name and refuses the last remaining tab. This removes that tab and all of its contents.'
    ],
    examples: ['orca sheets tab-delete <sheet> --tab "Obsolete import"']
  },
  {
    path: ['sheets', 'tab-duplicate'],
    summary: 'Copy a tab with its cells, formulas and formatting',
    usage: 'orca sheets tab-duplicate <sheet> <title> [--tab <name>] [--account <email>] [--json]',
    allowedFlags: flags('tab', 'title'),
    valueFlags: ['tab', 'title'],
    positionalArgs: ['ref', 'title'],
    notes: [
      ACCOUNT,
      TAB,
      "Creates a separate copy inside the same workbook using Google's tab duplication. The source remains unchanged."
    ],
    examples: ['orca sheets tab-duplicate <sheet> "January report" --tab Template']
  },
  {
    path: ['sheets', 'tab-rename'],
    summary: 'Rename a tab without changing its contents or identity',
    usage: 'orca sheets tab-rename <sheet> <title> [--tab <name>] [--account <email>] [--json]',
    allowedFlags: flags('tab', 'title'),
    valueFlags: ['tab', 'title'],
    positionalArgs: ['ref', 'title'],
    notes: [
      ACCOUNT,
      TAB,
      'Changes only the tab title; its numeric gid, cells and formatting remain.'
    ],
    examples: ['orca sheets tab-rename <sheet> "Final report" --tab Draft']
  },
  {
    path: ['sheets', 'tab-create'],
    summary: 'Add a tab to an existing spreadsheet',
    usage: 'orca sheets tab-create <sheet> <title> [--account <email>] [--json]',
    allowedFlags: flags('title'),
    valueFlags: ['title'],
    positionalArgs: ['ref', 'title'],
    notes: [
      ACCOUNT,
      'Adds an empty tab in the named workbook. Use sheets create to make a separate workbook.'
    ],
    examples: ['orca sheets tab-create <sheet> "December report"']
  },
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
