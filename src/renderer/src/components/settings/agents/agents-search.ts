import { getAgentSettingsRowId } from './agent-settings-navigation'
import {
  getClaudeSubagentNavigationTitle,
  getClaudeSubagentNavigationDescription,
  getClaudeSubagentNavigationSearchKeywords
} from './behavior/claude-subagent-navigation-copy'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import {
  getAgentAwakeDescription,
  getAgentAwakeSearchKeywords,
  getAgentAwakeTitle
} from './behavior/agent-awake-copy'
import {
  getAgentGeneratedTabTitlesDescription,
  getAgentGeneratedTabTitlesSearchKeywords,
  getAgentGeneratedTabTitlesTitle
} from './behavior/agent-generated-tab-title-copy'
import * as claudeNameSyncCopy from './behavior/claude-session-name-sync-copy'
import {
  getAgentStatusHooksDescription,
  getAgentStatusHooksSearchKeywords,
  getAgentStatusHooksTitle
} from './behavior/agent-status-hooks-copy'
import {
  getAgentCliUpdateCheckDescription,
  getAgentCliUpdateCheckSearchKeywords,
  getAgentCliUpdateCheckTitle
} from './behavior/agent-cli-update-check-copy'
import {
  getAgentWorkspaceTrustDescription,
  getAgentWorkspaceTrustSearchKeywords,
  getAgentWorkspaceTrustTitle
} from './behavior/agent-workspace-trust-copy'
import {
  getAgentCacheTimerDurationSearchEntry,
  getAgentCacheTimerSearchEntries
} from './behavior/agent-cache-timer-search'
import {
  getCodexTerminalServerIsolationDescription,
  getCodexTerminalServerIsolationSearchKeywords,
  getCodexTerminalServerIsolationTitle
} from './runtime/codex-terminal-server-isolation-copy'
import {
  getCodexHistorySharingDescription,
  getCodexHistorySharingSearchKeywords,
  getCodexHistorySharingTitle
} from './behavior/codex-history-sharing-copy'
import {
  getDeleteAgentHistorySearchEntry,
  getDeleteOrcaChatsSearchEntry
} from './behavior/delete-agent-history-search'
import { getDefaultAgentSearchEntry } from './launch/default-agent-search'
import { translate } from '@/i18n/i18n'
import {
  searchKeywords,
  translateSearchKeyword,
  uniqueKeywords
} from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

function buildAgentSettingsKeywords(): string[] {
  const keywords = searchKeywords([
    { key: 'auto.components.settings.agents.search.96ba2373b6', fallback: 'agent' },
    { key: 'auto.components.settings.agents.search.d8f3a8b8a0', fallback: 'default' },
    { key: 'auto.components.settings.agents.search.167daeb5e9', fallback: 'command' },
    { key: 'auto.components.settings.agents.search.be59907510', fallback: 'override' },
    { key: 'auto.components.settings.agents.search.a6d594c17d', fallback: 'install' },
    { key: 'auto.components.settings.agents.search.f2932bf22b', fallback: 'detected' },
    { key: 'auto.components.settings.agents.search.2afd3b5858', fallback: 'enable' },
    { key: 'auto.components.settings.agents.search.60393e1b17', fallback: 'disable' },
    { key: 'auto.components.settings.agents.search.2e188c771c', fallback: 'hide' },
    { key: 'auto.components.settings.agents.search.87fffe6c20', fallback: 'show' },
    { key: 'auto.components.settings.agents.search.permission', fallback: 'permission' },
    { key: 'auto.components.settings.agents.search.permissions', fallback: 'permissions' },
    { key: 'auto.components.settings.agents.search.yolo', fallback: 'yolo', englishOnly: true },
    { key: 'auto.components.settings.agents.search.manual', fallback: 'manual' },
    { key: 'settings.agents.permissionEachOwn', fallback: "Each agent's own settings" },
    { key: 'components.native-chat.composer.permissionFullAccess', fallback: 'Full access' },
    { key: 'settings.agents.approveForMe', fallback: 'approve for me' },
    {
      key: 'auto.components.settings.agents.search.e2b7c0dcd7',
      fallback: 'github',
      englishOnly: true
    }
  ])

  for (const agent of getAgentCatalog()) {
    keywords.push(...expandAgentSearchText(agent.id), ...expandAgentSearchText(agent.label))
    keywords.push(...expandAgentSearchText(agent.cmd))
  }

  return uniqueKeywords(keywords)
}

function expandAgentSearchText(value: string): string[] {
  const spaced = value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[-_]+/g, ' ')
    .trim()

  return spaced === value ? [value] : [value, spaced]
}

type AgentsPaneSearchOptions = {
  includeAgentAwake?: boolean
  includeDeleteAgentHistory?: boolean
  /** Chat UI's per-agent Chat | CLI choice, shown in the Installed list. */
  includeAgentChatChoice?: boolean
  includeAgentRuntime?: boolean
  includeAgentWorkspaceTrust?: boolean
  includeCodexTerminalServerIsolation?: boolean
  includeAgentCacheTimerDuration?: boolean
}

const AGENT_AWAKE_SEARCH_ENTRY_ID = 'agent-awake'
const DELETE_AGENT_HISTORY_SEARCH_ENTRY_ID = 'delete-agent-history'
const DELETE_ORCA_CHATS_SEARCH_ENTRY_ID = 'delete-orca-chats'
const AGENT_CHAT_CHOICE_SEARCH_ENTRY_ID = 'agent-chat-choice'
/** The Installed list, where each chat agent's row holds its Chat | CLI choice. */
export const AGENTS_INSTALLED_SECTION_ID = 'agents-installed'

/** The top Chat or Terminal tiles that set this computer's default. */
export const AGENT_DEFAULT_SURFACE_SECTION_ID = 'agents-default-surface'
export const AGENT_PERMISSIONS_SECTION_ID = 'agents-permissions'
const AGENT_WORKSPACE_TRUST_SEARCH_ENTRY_ID = 'agent-workspace-trust'
const AGENT_RUNTIME_SEARCH_ENTRY_ID = 'agent-runtime'
const CODEX_TERMINAL_SERVER_ISOLATION_SEARCH_ENTRY_ID = 'codex-terminal-server-isolation'
const AGENT_CACHE_TIMER_DURATION_SEARCH_ENTRY_ID = 'agent-cache-timer-duration'

const getAllAgentsPaneSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.agents.search.bb9ad95777', 'Agents'),
    description: translate(
      'auto.components.settings.agents.search.01926b9d8c',
      'Configure AI coding agents, default agent, and command overrides.'
    ),
    keywords: buildAgentSettingsKeywords()
  },
  ...getAgentCatalog().map((agent) => ({
    title: agent.label,
    description: agent.cmd,
    targetSectionId: getAgentSettingsRowId(agent.id),
    keywords: [agent.id, agent.cmd, ...(agent.searchAliases ?? [])]
  })),
  {
    title: translate('auto.components.settings.agents.search.1523c4190f', 'Agent runtime'),
    id: AGENT_RUNTIME_SEARCH_ENTRY_ID,
    description: translate(
      'auto.components.settings.agents.search.agentRuntimeDescription',
      'Choose whether agents are detected and launched on Windows or in WSL by default.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.agents.search.96ba2373b6', 'agent'),
      ...translateSearchKeyword('auto.components.settings.agents.search.runtime', 'runtime'),
      ...translateSearchKeyword('auto.components.settings.agents.search.d2952dfd74', 'location'),
      ...translateSearchKeyword(
        'auto.components.settings.agents.search.agentLocation',
        'agent location'
      ),
      ...translateSearchKeyword('auto.components.settings.agents.search.77c02fa3c3', 'windows'),
      ...translateSearchKeyword('auto.components.settings.agents.search.d608654c03', 'wsl'),
      ...translateSearchKeyword('auto.components.settings.agents.search.f622b8eb2a', 'linux'),
      ...translateSearchKeyword('auto.components.settings.agents.search.839e82c81f', 'detect'),
      ...translateSearchKeyword('auto.components.settings.agents.search.2814401339', 'installed'),
      ...translateSearchKeyword(
        'auto.components.settings.agents.search.installedAgentsWsl',
        'installed agents in wsl'
      ),
      ...translateSearchKeyword('auto.components.settings.agents.search.719f53350c', 'path')
    ]
  },
  {
    targetSectionId: AGENT_DEFAULT_SURFACE_SECTION_ID,
    title: translate('settings.agents.defaultSurfaceTitle', 'Open agents as'),
    description: translate(
      'settings.agents.defaultSurfaceDescription',
      'The default for agents on this computer.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.appearance.chat.title', 'Chat UI'),
      ...translateSearchKeyword('settings.chat.providers.searchTerminal', 'terminal'),
      ...translateSearchKeyword('settings.chat.providers.searchCli', 'CLI')
    ]
  },
  {
    id: AGENT_CHAT_CHOICE_SEARCH_ENTRY_ID,
    targetSectionId: AGENTS_INSTALLED_SECTION_ID,
    title: translate('settings.agents.chatChoiceTitle', 'Open as chat or CLI'),
    description: translate(
      'settings.agents.chatChoiceDescription',
      'Choose whether each agent opens as a chat or in its CLI.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.appearance.chat.title', 'Chat UI'),
      ...translateSearchKeyword('settings.chat.providers.searchCli', 'CLI'),
      ...translateSearchKeyword('settings.chat.providers.searchTerminal', 'terminal'),
      ...translateSearchKeyword('settings.chat.providers.title', 'Providers', {
        aliases: ['provider']
      }),
      ...translateSearchKeyword('settings.chat.providers.searchAgents', 'agents')
    ]
  },
  {
    title: getAgentStatusHooksTitle(),
    description: getAgentStatusHooksDescription(),
    keywords: getAgentStatusHooksSearchKeywords()
  },
  {
    title: getAgentCliUpdateCheckTitle(),
    description: getAgentCliUpdateCheckDescription(),
    keywords: getAgentCliUpdateCheckSearchKeywords()
  },
  {
    id: 'claude-subagent-navigation',
    title: getClaudeSubagentNavigationTitle(),
    description: getClaudeSubagentNavigationDescription(),
    keywords: getClaudeSubagentNavigationSearchKeywords()
  },
  {
    title: getAgentWorkspaceTrustTitle(),
    id: AGENT_WORKSPACE_TRUST_SEARCH_ENTRY_ID,
    description: getAgentWorkspaceTrustDescription(),
    keywords: getAgentWorkspaceTrustSearchKeywords()
  },
  {
    title: getCodexHistorySharingTitle(),
    description: getCodexHistorySharingDescription(),
    keywords: getCodexHistorySharingSearchKeywords()
  },
  { ...getDeleteOrcaChatsSearchEntry(), id: DELETE_ORCA_CHATS_SEARCH_ENTRY_ID },
  { ...getDeleteAgentHistorySearchEntry(), id: DELETE_AGENT_HISTORY_SEARCH_ENTRY_ID },
  {
    title: getCodexTerminalServerIsolationTitle(),
    id: CODEX_TERMINAL_SERVER_ISOLATION_SEARCH_ENTRY_ID,
    description: getCodexTerminalServerIsolationDescription(),
    keywords: getCodexTerminalServerIsolationSearchKeywords()
  },
  {
    title: getAgentGeneratedTabTitlesTitle(),
    description: getAgentGeneratedTabTitlesDescription(),
    keywords: getAgentGeneratedTabTitlesSearchKeywords()
  },
  {
    title: claudeNameSyncCopy.getClaudeSessionNameSyncTitle(),
    description: claudeNameSyncCopy.getClaudeSessionNameSyncDescription(),
    keywords: claudeNameSyncCopy.getClaudeSessionNameSyncSearchKeywords()
  },
  {
    title: getAgentAwakeTitle(),
    id: AGENT_AWAKE_SEARCH_ENTRY_ID,
    description: getAgentAwakeDescription(),
    keywords: getAgentAwakeSearchKeywords()
  },
  getDefaultAgentSearchEntry(),
  {
    targetSectionId: AGENT_PERMISSIONS_SECTION_ID,
    title: translate('auto.components.settings.agents.search.788559d398', 'Agent permissions'),
    description: translate(
      'settings.agents.permissionsSearchDescription',
      'Choose Approve for me, Full access, or each agent’s own permission settings.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.agents.search.permission', 'permission'),
      ...translateSearchKeyword(
        'auto.components.settings.agents.search.permissions',
        'permissions'
      ),
      ...translateSearchKeyword('auto.components.settings.agents.search.yolo', 'yolo'),
      ...translateSearchKeyword('auto.components.settings.agents.search.manual', 'manual'),
      ...translateSearchKeyword('settings.agents.permissionEachOwn', "Each agent's own settings"),
      ...translateSearchKeyword('settings.agents.approveForMe', 'approve for me'),
      ...translateSearchKeyword(
        'components.native-chat.composer.permissionFullAccess',
        'Full access'
      ),
      ...translateSearchKeyword('auto.components.settings.agents.search.skip', 'skip'),
      ...translateSearchKeyword('auto.components.settings.agents.search.checks', 'checks')
    ]
  },
  ...getAgentCacheTimerSearchEntries(),
  {
    ...getAgentCacheTimerDurationSearchEntry(),
    id: AGENT_CACHE_TIMER_DURATION_SEARCH_ENTRY_ID
  }
])

export function getAgentsPaneSearchEntries({
  includeAgentAwake = true,
  includeDeleteAgentHistory = true,
  includeAgentChatChoice = false,
  includeAgentRuntime = true,
  includeAgentWorkspaceTrust = true,
  includeCodexTerminalServerIsolation = true,
  includeAgentCacheTimerDuration = false
}: AgentsPaneSearchOptions = {}) {
  const hiddenRules: readonly (readonly [boolean, string])[] = [
    [!includeAgentAwake, AGENT_AWAKE_SEARCH_ENTRY_ID],
    [!includeDeleteAgentHistory, DELETE_AGENT_HISTORY_SEARCH_ENTRY_ID],
    [!includeDeleteAgentHistory, DELETE_ORCA_CHATS_SEARCH_ENTRY_ID],
    [!includeAgentChatChoice, AGENT_CHAT_CHOICE_SEARCH_ENTRY_ID],
    [!includeAgentRuntime, AGENT_RUNTIME_SEARCH_ENTRY_ID],
    [!includeAgentWorkspaceTrust, AGENT_WORKSPACE_TRUST_SEARCH_ENTRY_ID],
    [!includeCodexTerminalServerIsolation, CODEX_TERMINAL_SERVER_ISOLATION_SEARCH_ENTRY_ID],
    [!includeAgentCacheTimerDuration, AGENT_CACHE_TIMER_DURATION_SEARCH_ENTRY_ID]
  ]
  const hiddenIds = new Set<string>()
  for (const [hidden, id] of hiddenRules) {
    if (hidden) {
      hiddenIds.add(id)
    }
  }
  return getAllAgentsPaneSearchEntries().filter(
    (entry) => !('id' in entry) || typeof entry.id !== 'string' || !hiddenIds.has(entry.id)
  )
}
