import type { CommandSpec } from './command-spec'
import { ROOT_HELP_SECTIONS, type RootHelpRow } from './root-help-row'
import { ROOT_HELP_TEXT_SECONDARY } from './root-help-text-secondary'

type LabeledRow = RootHelpRow & { label: string; summary: string }

// Rows for a command family or an alias, which have no spec of their own.
export const ROOT_HELP_GROUP_ROWS: LabeledRow[] = [
  {
    label: 'artifacts',
    section: 'Artifacts',
    summary: 'Publish, list, update, and manage shared Orca artifacts'
  },
  {
    label: 'plugin catalog',
    section: 'Plugins',
    summary: 'List, add (needs --approve) or remove plugin catalogs'
  },
  {
    label: 'plugin system on|off',
    section: 'Plugins',
    order: 1,
    summary: 'Turn plugins on or off for the Orca host'
  },
  {
    label: 'slack find|check',
    section: 'Bots',
    summary: 'Find a Slack channel by name or link; check the bot is in it'
  },
  {
    label: 'slack read|post|react',
    section: 'Bots',
    summary: 'Read, post or react in Slack as this bot'
  },
  {
    label: 'google status|connect',
    section: 'Bots',
    summary: 'Connect Google on this computer; see which services work'
  },
  {
    label: 'gmail search|read',
    section: 'Bots',
    summary: 'Find and read mail as the connected Google account'
  },
  {
    label: 'gmail draft|send',
    section: 'Bots',
    summary: 'Draft mail (new, reply, forward); send a draft'
  },
  {
    label: 'gmail archive|label',
    section: 'Bots',
    summary: 'Tidy mail: archive, label, mark-read'
  },
  {
    label: 'calendar list|get',
    section: 'Bots',
    summary: 'Events (today and tomorrow by default) and one in full'
  },
  {
    label: 'calendar create|update',
    section: 'Bots',
    summary: 'Change events; delete cancels, respond answers invites'
  },
  {
    label: 'drive search|read|upload',
    section: 'Bots',
    order: 2,
    summary: 'Find, read, upload, file and share Drive files'
  },
  {
    label: 'docs read|replace|comment',
    section: 'Bots',
    order: 2,
    summary: 'Read a Doc; edit it directly or as suggestions'
  },
  {
    label: 'sheets read|write|upsert',
    section: 'Bots',
    order: 2,
    summary: 'Read and write Google Sheets cells'
  },
  {
    label: 'agent hooks',
    section: 'Agents',
    summary: 'Inspect and toggle Orca agent lifecycle hooks'
  },
  { label: 'terminal focus', section: 'Terminals', order: 1, summary: 'Alias for terminal switch' },
  { label: 'linear', section: 'Linear', summary: 'Read and write Linear issues for agents' },
  { label: 'jira', section: 'Jira', summary: 'Read and write Jira issues for agents' },
  {
    label: 'azure-boards',
    section: 'Azure DevOps',
    summary: 'Read Azure Boards work items for agents'
  },
  {
    label: 'azure-devops pr',
    section: 'Azure DevOps',
    summary: 'Read Azure DevOps pull requests for review'
  },
  {
    label: 'browser',
    section: 'Browser Automation',
    summary: "Drive Orca's embedded browser; see `orca browser --help`"
  }
]

export function formatRootHelp(specs: CommandSpec[]): string {
  const rows = [...specs.flatMap(specRow), ...ROOT_HELP_GROUP_ROWS].sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0)
  )
  const sections = ROOT_HELP_SECTIONS.flatMap((section) => [
    '',
    `${section}:`,
    ...rows
      .filter((row) => row.section === section)
      .map((row) => `  ${row.label.padEnd(25)} ${row.summary}`)
  ])
  return [
    'orca',
    '',
    'Usage: orca <command> [options]',
    ...sections,
    ROOT_HELP_TEXT_SECONDARY
  ].join('\n')
}

function specRow({ path, summary, rootHelp }: CommandSpec): LabeledRow[] {
  if (!rootHelp) {
    return []
  }
  const label = [...path, ...(rootHelp.args ? [rootHelp.args] : [])].join(' ')
  return [{ summary, ...rootHelp, label }]
}
