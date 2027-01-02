export const ROOT_HELP_SECTIONS = [
  'Startup',
  'Diagnostics',
  'Agent Discovery',
  'References',
  'Agent Sessions',
  'Accounts',
  'Skills',
  'Artifacts',
  'Hosts',
  'Environments',
  'MCP servers',
  'Plugins',
  'Environment Recipes',
  'Automations',
  'Bots',
  'Projects',
  'Repos',
  'Worktrees',
  'Workspace Cleanup',
  'Agents',
  'Chats',
  'Files',
  'Terminals',
  'Orchestration',
  'Computer Use',
  'Linear',
  'Jira',
  'Azure DevOps',
  'Mobile Emulator (iOS Simulator / Android)',
  'Browser Automation'
] as const

export type RootHelpRow = {
  section: (typeof ROOT_HELP_SECTIONS)[number]
  // Like CSS `order`: defaults to 0, and ties keep COMMAND_SPECS order.
  order?: number
  // Arguments shown after the command path.
  args?: string
  // Shorter wording for the root help; defaults to the spec's summary.
  summary?: string
}
