import { getAgentSettingsRowId } from './agent-settings-navigation'
import {
  getClaudeSubagentNavigationTitle,
  getClaudeSubagentNavigationDescription,
  getClaudeSubagentNavigationSearchKeywords
} from './behavior/claude-subagent-navigation-copy'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import { AGENT_AWAKE_SEARCH_ENTRY_ID, getAgentAwakeSearchEntry } from './behavior/agent-awake-copy'
import {
  getKeepScreenOnSearchEntry,
  KEEP_SCREEN_ON_SEARCH_ENTRY_ID
} from './behavior/keep-screen-on-copy'
import {
  getAgentGeneratedTabTitlesDescription,
  getAgentGeneratedTabTitlesSearchKeywords,
  getAgentGeneratedTabTitlesTitle
} from './behavior/agent-generated-tab-title-copy'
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
  getCodexGlobalInstructionsOverrideDescription,
  getCodexGlobalInstructionsOverrideSearchKeywords,
  getCodexGlobalInstructionsOverrideTitle
} from './behavior/codex-global-instructions-override-copy'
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
import { searchKeywords, uniqueKeywords } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

function buildAgentSettingsKeywords(): string[] {
  const keywords = searchKeywords([
    ['auto.components.settings.agents.search.96ba2373b6', 'agent'],
    ['auto.components.settings.agents.search.d8f3a8b8a0', 'default'],
    ['auto.components.settings.agents.search.167daeb5e9', 'command'],
    ['auto.components.settings.agents.search.be59907510', 'override'],
    ['auto.components.settings.agents.search.a6d594c17d', 'install'],
    ['auto.components.settings.agents.search.f2932bf22b', 'detected'],
    ['auto.components.settings.agents.search.2afd3b5858', 'enable'],
    ['auto.components.settings.agents.search.60393e1b17', 'disable'],
    ['auto.components.settings.agents.search.2e188c771c', 'hide'],
    ['auto.components.settings.agents.search.87fffe6c20', 'show'],
    ['auto.components.settings.agents.search.permission', 'permission'],
    ['auto.components.settings.agents.search.permissions', 'permissions'],
    ['auto.components.settings.agents.search.yolo', 'yolo', { englishOnly: true }],
    ['auto.components.settings.agents.search.manual', 'manual'],
    ['settings.agents.permissionEachOwn', "Each agent's own settings"],
    ['components.native-chat.composer.permissionFullAccess', 'Full access'],
    ['settings.agents.approveForMe', 'approve for me'],
    ['auto.components.settings.agents.search.e2b7c0dcd7', 'github', { englishOnly: true }]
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
  includeCodexGlobalInstructionsOverride?: boolean
  includeCodexTerminalServerIsolation?: boolean
  includeAgentCacheTimerDuration?: boolean
}

const DELETE_AGENT_HISTORY_SEARCH_ENTRY_ID = 'delete-agent-history'
const DELETE_ORCA_CHATS_SEARCH_ENTRY_ID = 'delete-orca-chats'
const AGENT_CHAT_CHOICE_SEARCH_ENTRY_ID = 'agent-chat-choice'
/** The Installed list, where each chat agent's row holds its Chat | CLI choice. */
export const AGENTS_INSTALLED_SECTION_ID = 'agents-installed'
export const CUSTOM_ACP_AGENTS_SECTION_ID = 'agents-custom-acp'
export const CUSTOM_CLI_AGENTS_SECTION_ID = 'agents-custom-cli'

/** The top Chat or Terminal tiles that set this computer's default. */
export const AGENT_DEFAULT_SURFACE_SECTION_ID = 'agents-default-surface'
export const AGENT_PERMISSIONS_SECTION_ID = 'agents-permissions'
const AGENT_WORKSPACE_TRUST_SEARCH_ENTRY_ID = 'agent-workspace-trust'
const AGENT_RUNTIME_SEARCH_ENTRY_ID = 'agent-runtime'
const CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_SEARCH_ENTRY_ID = 'codex-global-instructions-override'
const CODEX_TERMINAL_SERVER_ISOLATION_SEARCH_ENTRY_ID = 'codex-terminal-server-isolation'
const AGENT_CACHE_TIMER_DURATION_SEARCH_ENTRY_ID = 'agent-cache-timer-duration'

const getAllAgentsPaneSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.agents.search.bb9ad95777', 'Agents'),
    description: translate(
      'auto.components.settings.agents.search.01926b9d8c',
      'Choose a default agent and customize launch commands.'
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
      'settings.agents.runtimeWhere',
      'Choose where Orca looks for agents and starts them.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.agents.search.96ba2373b6', 'agent'],
      ['auto.components.settings.agents.search.runtime', 'runtime'],
      ['auto.components.settings.agents.search.d2952dfd74', 'location'],
      ['auto.components.settings.agents.search.agentLocation', 'agent location'],
      ['auto.components.settings.agents.search.77c02fa3c3', 'windows'],
      ['auto.components.settings.agents.search.d608654c03', 'wsl'],
      ['auto.components.settings.agents.search.f622b8eb2a', 'linux'],
      ['auto.components.settings.agents.search.839e82c81f', 'detect'],
      ['auto.components.settings.agents.search.2814401339', 'installed'],
      ['auto.components.settings.agents.search.installedAgentsWsl', 'installed agents in wsl'],
      ['auto.components.settings.agents.search.719f53350c', 'path']
    ])
  },
  {
    targetSectionId: AGENT_DEFAULT_SURFACE_SECTION_ID,
    title: translate('settings.agents.defaultSurfaceTitle', 'Open agents as'),
    description: translate(
      'settings.agents.defaultSurfaceDescription',
      'The default for agents on this computer.'
    ),
    keywords: searchKeywords([
      ['settings.appearance.chat.title', 'Chat UI'],
      ['settings.chat.providers.searchTerminal', 'terminal'],
      ['settings.chat.providers.searchCli', 'CLI']
    ])
  },
  {
    id: AGENT_CHAT_CHOICE_SEARCH_ENTRY_ID,
    targetSectionId: AGENTS_INSTALLED_SECTION_ID,
    title: translate('settings.agents.chatChoiceTitle', 'Open as chat or CLI'),
    description: translate(
      'settings.agents.chatChoiceDescription',
      'Open each agent in chat or its CLI.'
    ),
    keywords: searchKeywords([
      ['settings.appearance.chat.title', 'Chat UI'],
      ['settings.chat.providers.searchCli', 'CLI'],
      ['settings.chat.providers.searchTerminal', 'terminal'],
      ['settings.chat.providers.title', 'Providers', { aliases: ['provider'] }],
      ['settings.chat.providers.searchAgents', 'agents']
    ])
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
  {
    title: getCodexGlobalInstructionsOverrideTitle(),
    id: CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_SEARCH_ENTRY_ID,
    description: getCodexGlobalInstructionsOverrideDescription(),
    keywords: getCodexGlobalInstructionsOverrideSearchKeywords()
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
  getAgentAwakeSearchEntry(),
  getKeepScreenOnSearchEntry(),
  getDefaultAgentSearchEntry(),
  {
    targetSectionId: AGENT_PERMISSIONS_SECTION_ID,
    title: translate('auto.components.settings.agents.search.788559d398', 'Agent permissions'),
    description: translate(
      'settings.agents.permissionsSearchDescription',
      'Choose Approve for me, Full access, or each agent’s own permission settings.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.agents.search.permission', 'permission'],
      ['auto.components.settings.agents.search.permissions', 'permissions'],
      ['auto.components.settings.agents.search.yolo', 'yolo'],
      ['auto.components.settings.agents.search.manual', 'manual'],
      ['settings.agents.permissionEachOwn', "Each agent's own settings"],
      ['settings.agents.approveForMe', 'approve for me'],
      ['components.native-chat.composer.permissionFullAccess', 'Full access'],
      ['auto.components.settings.agents.search.skip', 'skip'],
      ['auto.components.settings.agents.search.checks', 'checks']
    ])
  },
  {
    targetSectionId: CUSTOM_ACP_AGENTS_SECTION_ID,
    title: translate('settings.chat.customAcp.title', 'Custom ACP agents'),
    description: translate(
      'settings.chat.customAcp.description',
      'Add agents from the Official ACP Registry or define your own stdio ACP connectors for Chat UI.'
    ),
    keywords: searchKeywords([
      ['settings.chat.customAcp.searchAcp', 'acp'],
      ['settings.chat.customAcp.searchRegistry', 'registry'],
      ['settings.chat.customAcp.searchCustom', 'custom'],
      ['settings.chat.customAcp.searchConnector', 'connector'],
      ['settings.chat.customAcp.searchBringYourOwn', 'bring your own']
    ])
  },
  {
    targetSectionId: CUSTOM_CLI_AGENTS_SECTION_ID,
    title: translate('settings.chat.customCli.title', 'Custom CLI agents'),
    description: translate(
      'settings.chat.customCli.description',
      'Configure custom terminal CLI/TUI agents with optional OSC 7501, Claude hook, or Pi extension status reporting.'
    ),
    keywords: searchKeywords([
      ['settings.chat.customCli.searchCli', 'cli'],
      ['settings.chat.customCli.searchTui', 'tui'],
      ['settings.chat.customCli.searchTerminal', 'terminal'],
      ['settings.chat.customCli.searchCustom', 'custom'],
      ['settings.chat.customCli.searchHooks', 'hooks'],
      ['settings.chat.customCli.searchOsc', 'osc 7501']
    ])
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
  includeCodexGlobalInstructionsOverride = true,
  includeCodexTerminalServerIsolation = true,
  includeAgentCacheTimerDuration = false
}: AgentsPaneSearchOptions = {}) {
  const hiddenRules: readonly (readonly [boolean, string])[] = [
    [!includeAgentAwake, AGENT_AWAKE_SEARCH_ENTRY_ID],
    [!includeAgentAwake, KEEP_SCREEN_ON_SEARCH_ENTRY_ID],
    [!includeDeleteAgentHistory, DELETE_AGENT_HISTORY_SEARCH_ENTRY_ID],
    [!includeDeleteAgentHistory, DELETE_ORCA_CHATS_SEARCH_ENTRY_ID],
    [!includeAgentChatChoice, AGENT_CHAT_CHOICE_SEARCH_ENTRY_ID],
    [!includeAgentRuntime, AGENT_RUNTIME_SEARCH_ENTRY_ID],
    [!includeAgentWorkspaceTrust, AGENT_WORKSPACE_TRUST_SEARCH_ENTRY_ID],
    [!includeCodexGlobalInstructionsOverride, CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_SEARCH_ENTRY_ID],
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
