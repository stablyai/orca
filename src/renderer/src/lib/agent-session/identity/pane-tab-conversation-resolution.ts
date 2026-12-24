import type { AgentProviderSessionMetadata } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type {
  AgentStatusEntry,
  AgentType
} from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type {
  TerminalPaneLayoutNode,
  TerminalTab
} from '../../../../../shared/workspace-layout/terminal-tab-types'
import { collectLayoutLeafIdsInOrder } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import type { AgentPaneConversationIdentity } from '@/store/slices/agent-status/conversation/agent-pane-conversation'
import { getIndexedWorktreeMap } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import type { AppState } from '@/store/types'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'

export type AgentPaneConversation<Agent extends AgentType> = {
  agent: Agent
  executionHostId: ExecutionHostId
  providerSession: AgentProviderSessionMetadata
  refresh: boolean
  tabId: string
  paneKey: string
  worktreeId: string
}

export type TabConversationRecordSources = {
  sleepingKeysForTab: (tabId: string) => Iterable<string>
  conversationKeysForTab: (tabId: string) => Iterable<string>
}

export type ResolveTabConversationOptions = {
  runningAgentsOnly?: boolean
  includeLastReported?: boolean
  skipHostNamedTabs?: boolean
  paneKey?: string
}

type RequestCandidate<Agent extends AgentType> = AgentPaneConversation<Agent> & {
  priority: number
}

const layoutLeafIdsCache = new WeakMap<TerminalPaneLayoutNode, ReadonlySet<string>>()

function getLayoutLeafIds(
  root: TerminalPaneLayoutNode | null | undefined
): ReadonlySet<string> | undefined {
  if (!root) {
    return undefined
  }
  let leafIds = layoutLeafIdsCache.get(root)
  if (!leafIds) {
    leafIds = new Set(collectLayoutLeafIdsInOrder(root))
    layoutLeafIdsCache.set(root, leafIds)
  }
  return leafIds
}

export function tabIdFromPaneKey(paneKey: string, tabId?: string): string | null {
  return tabId?.trim() || parsePaneKey(paneKey)?.tabId || null
}

function activePaneKey(state: AppState, tabId: string): string | null {
  const activeLeafId = state.terminalLayoutsByTabId[tabId]?.activeLeafId
  return activeLeafId ? `${tabId}:${activeLeafId}` : null
}

const lastTabByIdCache = new WeakMap<readonly TerminalTab[], Map<string, TerminalTab>>()
const TAB_BUCKET_MAP_THRESHOLD = 8

export function findLastTabWithId(
  tabsByWorktree: AppState['tabsByWorktree'],
  worktreeId: string,
  tabId: string
): TerminalTab | undefined {
  const tabs = Object.hasOwn(tabsByWorktree, worktreeId) ? tabsByWorktree[worktreeId] : undefined
  if (!tabs) {
    return undefined
  }
  if (tabs.length <= TAB_BUCKET_MAP_THRESHOLD) {
    for (let index = tabs.length - 1; index >= 0; index -= 1) {
      if (tabs[index].id === tabId) {
        return tabs[index]
      }
    }
    return undefined
  }
  let byId = lastTabByIdCache.get(tabs)
  if (!byId) {
    byId = new Map()
    for (const tab of tabs) {
      byId.set(tab.id, tab)
    }
    lastTabByIdCache.set(tabs, byId)
  }
  return byId.get(tabId)
}

export function sleepingRecordTabId(
  paneKey: string,
  record: AppState['sleepingAgentSessionsByPaneKey'][string]
): string | null {
  return record.providerSession?.id ? tabIdFromPaneKey(paneKey, record.tabId) : null
}

export function sameSleepingRecordFact(
  left: AppState['sleepingAgentSessionsByPaneKey'][string],
  right: AppState['sleepingAgentSessionsByPaneKey'][string]
): boolean {
  return (
    left.agent === right.agent &&
    left.paneKey === right.paneKey &&
    left.tabId === right.tabId &&
    left.worktreeId === right.worktreeId &&
    left.providerSession?.key === right.providerSession?.key &&
    left.providerSession?.id === right.providerSession?.id &&
    left.providerSession?.transcriptPath === right.providerSession?.transcriptPath
  )
}

export function conversationIdentityTabId(
  _paneKey: string,
  identity: AgentPaneConversationIdentity
): string | null {
  return identity.providerSession?.id ? (parsePaneKey(identity.paneKey)?.tabId ?? null) : null
}

export function sameConversationIdentityFact(
  left: AgentPaneConversationIdentity,
  right: AgentPaneConversationIdentity
): boolean {
  return (
    left.agent === right.agent &&
    left.paneKey === right.paneKey &&
    left.worktreeId === right.worktreeId &&
    left.executionHostId === right.executionHostId &&
    left.connectionId === right.connectionId &&
    left.providerSession?.key === right.providerSession?.key &&
    left.providerSession?.id === right.providerSession?.id &&
    left.providerSession?.transcriptPath === right.providerSession?.transcriptPath
  )
}

function liveCandidateFields(entry: AgentStatusEntry) {
  return {
    paneKey: entry.paneKey,
    priority: 30,
    refresh: true,
    tabId: entry.tabId,
    worktreeId: entry.worktreeId
  }
}

/** Resolves one tab's winning conversation from only that tab's live, sleeping, and last-reported panes. */
export function resolveTabAgentPaneConversation<Agent extends AgentType>(
  state: AppState,
  tab: TerminalTab,
  worktreeId: string,
  isAgent: (agent: AgentType | null | undefined) => agent is Agent,
  options: ResolveTabConversationOptions = {},
  sources: TabConversationRecordSources
): AgentPaneConversation<Agent> | null {
  if (options.skipHostNamedTabs && tab.sessionTitleFromHost) {
    return null
  }
  const leafIds = getLayoutLeafIds(state.terminalLayoutsByTabId[tab.id]?.root)
  const activeKey = activePaneKey(state, tab.id)
  let resolvedHostId: ExecutionHostId | undefined
  const hostId = (): ExecutionHostId =>
    (resolvedHostId ??= getExecutionHostIdForWorktree(state, worktreeId))

  let winner: RequestCandidate<Agent> | null = null

  const consider = (
    current: RequestCandidate<Agent> | null,
    args: {
      agent: Agent
      paneKey: string
      priority: number
      providerSession: AgentProviderSessionMetadata
      refresh: boolean
      tabId?: string
      worktreeId?: string
    }
  ): RequestCandidate<Agent> | null => {
    const tabId = tabIdFromPaneKey(args.paneKey, args.tabId)
    const pane = parsePaneKey(args.paneKey)
    if (
      tabId !== tab.id ||
      (pane && (pane.tabId !== tabId || (leafIds && !leafIds.has(pane.leafId)))) ||
      (args.worktreeId !== undefined && args.worktreeId !== worktreeId)
    ) {
      return current
    }
    const priority = args.priority + (activeKey === args.paneKey ? 100 : 0)
    if ((current?.priority ?? -1) >= priority) {
      return current
    }
    return {
      agent: args.agent,
      executionHostId: hostId(),
      providerSession: args.providerSession,
      refresh: args.refresh,
      tabId,
      paneKey: args.paneKey,
      worktreeId,
      priority
    }
  }

  const singlePaneKey = options.paneKey
  const liveKeys = singlePaneKey
    ? [singlePaneKey]
    : state.agentStatusByPaneKey.sessionKeysForTab(tab.id)
  for (const paneKey of liveKeys) {
    const entry = state.agentStatusByPaneKey.get(paneKey)
    if (!entry || !isAgent(entry.agentType) || !entry.providerSession?.id) {
      continue
    }
    winner = consider(winner, {
      ...liveCandidateFields(entry),
      agent: entry.agentType,
      providerSession: entry.providerSession
    })
    if (winner && winner.priority >= 130) {
      break
    }
  }

  if (!options.runningAgentsOnly && (!winner || winner.priority < 120)) {
    const sleepingKeys = singlePaneKey ? [singlePaneKey] : sources.sleepingKeysForTab(tab.id)
    for (const paneKey of sleepingKeys) {
      const record = state.sleepingAgentSessionsByPaneKey[paneKey]
      if (!record || !isAgent(record.agent) || !record.providerSession?.id) {
        continue
      }
      winner = consider(winner, {
        agent: record.agent,
        paneKey: record.paneKey,
        priority: 20,
        providerSession: record.providerSession,
        refresh: false,
        tabId: record.tabId,
        worktreeId: record.worktreeId
      })
      if (winner && winner.priority >= 120) {
        break
      }
    }
  }

  const canLastReportedWin =
    (!options.runningAgentsOnly || options.includeLastReported) &&
    (!winner || (winner.priority < 100 && activeKey !== null))
  if (canLastReportedWin) {
    const conversations = state.agentConversationsByPaneKey
    if (conversations) {
      const conversationKeys = singlePaneKey
        ? [singlePaneKey]
        : sources.conversationKeysForTab(tab.id)
      let repoConnectionLoaded = false
      let repoConnectionId: string | null | undefined
      for (const paneKey of conversationKeys) {
        if (winner && activeKey !== paneKey) {
          continue
        }
        const identity = conversations[paneKey]
        if (!identity || !isAgent(identity.agent) || !identity.providerSession?.id) {
          continue
        }
        const pane = parsePaneKey(identity.paneKey)
        if (
          !pane ||
          pane.tabId !== tab.id ||
          identity.worktreeId !== worktreeId ||
          (leafIds && !leafIds.has(pane.leafId)) ||
          identity.executionHostId !== hostId()
        ) {
          continue
        }
        if (!repoConnectionLoaded) {
          repoConnectionLoaded = true
          const worktree = getIndexedWorktreeMap(selectWorktreesByRepo(state)).get(worktreeId)
          const repo = worktree ? getIndexedRepoMap(state.repos).get(worktree.repoId) : undefined
          repoConnectionId = repo === undefined ? undefined : (repo.connectionId ?? null)
        }
        if (repoConnectionId !== undefined && identity.connectionId !== repoConnectionId) {
          continue
        }
        winner = consider(winner, {
          ...identity,
          agent: identity.agent,
          providerSession: identity.providerSession,
          priority: 0,
          refresh: false
        })
        if (winner && winner.priority >= 100) {
          break
        }
      }
    }
  }

  if (!winner || (singlePaneKey && winner.paneKey !== singlePaneKey)) {
    return null
  }
  const { priority: _priority, ...request } = winner
  return request
}
