import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const getOrcaCloudBillingSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.billing.title', 'Plan & billing'),
    description: translate(
      'settings.orcaCloud.billing.searchDescription',
      'Your Orca Cloud plan, sandbox hours, overage and payment.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.orcaCloud.billing.keywordPlan', 'plan'),
      ...translateSearchKeyword('settings.orcaCloud.billing.keywordBilling', 'billing'),
      ...translateSearchKeyword('settings.orcaCloud.billing.keywordInvoice', 'invoice'),
      ...translateSearchKeyword('settings.orcaCloud.billing.keywordUsage', 'usage'),
      ...translateSearchKeyword('settings.orcaCloud.billing.keywordOverage', 'overage')
    ]
  }
])

/** Orca Cloud › Orca API keys (and connected apps): one row that opens the web console. */
export const getOrcaCloudApiConsoleSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('settings.cloudConsole.api.orcaKeysTitle', 'Orca API keys'),
    description: translate(
      'settings.cloudConsole.api.searchDescription',
      'Create and revoke Orca API keys and disconnect MCP apps in your browser.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.cloudConsole.api.keywordApiKey', 'api key'),
      ...translateSearchKeyword('settings.cloudConsole.api.keywordToken', 'token'),
      ...translateSearchKeyword('settings.cloudConsole.api.keywordMcp', 'mcp'),
      ...translateSearchKeyword('settings.cloudConsole.api.keywordCli', 'cli')
    ]
  }
])

/** Account › "Team & admin": the web console's team, billing and admin pages. */
export const getOrcaCloudTeamAdminSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('settings.cloudConsole.teamAdmin.title', 'Team & admin'),
    description: translate(
      'settings.cloudConsole.teamAdmin.description',
      'Manage members, billing, single sign-on and the audit log in your browser.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.cloudConsole.teamAdmin.keywordTeam', 'team'),
      ...translateSearchKeyword('settings.cloudConsole.teamAdmin.keywordMembers', 'members'),
      ...translateSearchKeyword('settings.cloudConsole.teamAdmin.keywordInvite', 'invite'),
      ...translateSearchKeyword('settings.cloudConsole.teamAdmin.keywordSso', 'sso'),
      ...translateSearchKeyword('settings.cloudConsole.teamAdmin.keywordAudit', 'audit log'),
      ...translateSearchKeyword('settings.cloudConsole.teamAdmin.keywordEnterprise', 'enterprise')
    ]
  }
])

export const getOrcaCloudWorkspacesSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('settings.teamWorkspaces.title', 'Cloud workspaces'),
    description: translate(
      'settings.teamWorkspaces.searchDescription',
      'Every cloud workspace on your team, to open, sleep or archive.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.teamWorkspaces.keywordCloud', 'cloud workspaces'),
      ...translateSearchKeyword('settings.teamWorkspaces.keywordTeam', 'team workspaces'),
      ...translateSearchKeyword('settings.teamWorkspaces.keywordSandboxes', 'sandboxes'),
      ...translateSearchKeyword('settings.teamWorkspaces.keywordArchive', 'archive')
    ]
  }
])

export const getOrcaCloudSecretsSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('cloudSecrets.title', 'Cloud secrets'),
    description: translate(
      'cloudSecrets.searchDescription',
      'Environment variables and agent keys for Orca Cloud workspaces: personal, shared with your team, or per repository.'
    ),
    keywords: [
      ...translateSearchKeyword('cloudSecrets.keywordSecret', 'secret'),
      ...translateSearchKeyword('cloudSecrets.keywordEnv', 'environment variable'),
      ...translateSearchKeyword('cloudSecrets.keywordDotenv', '.env'),
      ...translateSearchKeyword('cloudSecrets.keywordApiKey', 'api key'),
      ...translateSearchKeyword('cloudSecrets.keywordGateway', 'ai gateway')
    ]
  }
])

/** Account & billing's "Wake sleeping workspaces early" (this computer's choice; spends sandbox hours). */
export const getOrcaCloudPredictiveWakeSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate(
      'auto.components.settings.orcaCloudPredictiveWake.title',
      'Wake sleeping workspaces early'
    ),
    keywords: [
      ...translateSearchKeyword('settings.orcaCloud.environments.keywordWake', 'wake'),
      ...translateSearchKeyword('settings.orcaCloud.environments.keywordSandbox', 'sandbox')
    ]
  }
])

export const getOrcaCloudEnvironmentsSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('settings.orcaCloud.environments.title', 'Cloud environments'),
    description: translate(
      'settings.orcaCloud.environments.searchDescriptionSaved',
      'Repositories and install script built into a saved environment, and waking cloud workspaces before you open them.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.orcaCloud.environments.keywordSnapshot', 'snapshot'),
      ...translateSearchKeyword('settings.orcaCloud.environments.keywordInstall', 'install script'),
      ...translateSearchKeyword('settings.orcaCloud.environments.keywordWake', 'wake'),
      ...translateSearchKeyword('settings.orcaCloud.environments.keywordSandbox', 'sandbox')
    ]
  }
])

export const getOrcaCloudMcpSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('cloudMcpSync.title', 'MCP servers'),
    description: translate(
      'settings.orcaCloud.mcp.searchDescription',
      'Choose which MCP servers from this computer sync to your cloud workspaces.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.orcaCloud.mcp.keywordMcp', 'mcp'),
      ...translateSearchKeyword('settings.orcaCloud.mcp.keywordSync', 'sync'),
      ...translateSearchKeyword('settings.orcaCloud.mcp.keywordCloud', 'cloud')
    ]
  }
])

export const getOrcaCloudLocalCommandsSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('localCommands.settings.title', 'Commands on this computer'),
    description: translate(
      'localCommands.settings.searchDescription',
      'Let agents in cloud workspaces ask to run commands on this computer, with your approval.'
    ),
    keywords: [
      ...translateSearchKeyword('localCommands.settings.keywordLocal', 'local command'),
      ...translateSearchKeyword('localCommands.settings.keywordApprove', 'approve'),
      ...translateSearchKeyword('settings.orcaCloud.mcp.keywordCloud', 'cloud')
    ]
  }
])

export const getOrcaCloudSkillsSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('cloudAgentConfig.title', 'Skills, agents & memory'),
    description: translate(
      'settings.orcaCloud.agentConfig.searchDescription',
      'Sync Claude and Codex skills, slash commands, subagents, output styles and memory from this computer to your cloud workspaces.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.orcaCloud.skills.keywordSkills', 'skills'),
      ...translateSearchKeyword('settings.orcaCloud.skills.keywordCommands', 'slash commands'),
      ...translateSearchKeyword('settings.orcaCloud.skills.keywordPrompts', 'prompts'),
      ...translateSearchKeyword('settings.orcaCloud.agentConfig.keywordSubagents', 'subagents'),
      ...translateSearchKeyword('settings.orcaCloud.agentConfig.keywordMemory', 'memory'),
      ...translateSearchKeyword(
        'settings.orcaCloud.agentConfig.keywordOutputStyles',
        'output styles'
      ),
      ...translateSearchKeyword('settings.orcaCloud.mcp.keywordSync', 'sync'),
      ...translateSearchKeyword('settings.orcaCloud.mcp.keywordCloud', 'cloud')
    ]
  }
])
