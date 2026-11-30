import type { AgentProviderSessionMetadata } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { isPersonWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'
import type {
  AgentStatusEntry,
  AgentType
} from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { AppState } from '@/store/types'
import type { AgentPaneConversationIdentity } from '@/store/slices/agent-status/conversation/agent-pane-conversation'
import '../../../components/terminal-pane/layout/terminal-layout-leaf-traversal'
import { collectLayoutLeafIdsInOrder } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { getIndexedWorktreeMap } from '@/store/slices/worktrees/listing/worktree-catalog-index'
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

type ConversationTab = TerminalTab & { worktreeId: string; leafIds?: ReadonlySet<string> }

type RequestCandidate<Agent extends AgentType> = AgentPaneConversation<Agent> & {
  priority: number
}

function tabIdFromPaneKey(paneKey: string, tabId?: string): string | null {
  return tabId?.trim() || parsePaneKey(paneKey)?.tabId || null
}

function activePaneKey(state: AppState, tabId: string): string | null {
  const activeLeafId = state.terminalLayoutsByTabId[tabId]?.activeLeafId
  return activeLeafId ? `${tabId}:${activeLeafId}` : null
}

function registerCandidate<Agent extends AgentType>(
  state: AppState,
  tabsById: ReadonlyMap<string, ConversationTab>,
  candidates: Map<string, RequestCandidate<Agent>>,
  isAgent: (agent: AgentType | null | undefined) => agent is Agent,
  args: {
    agent: AgentType | null | undefined
    paneKey: string
    priority: number
    providerSession: AgentProviderSessionMetadata | undefined
    refresh: boolean
    tabId?: string
    worktreeId?: string
  }
): void {
  if (!isAgent(args.agent) || !args.providerSession?.id) {
    return
  }
  const tabId = tabIdFromPaneKey(args.paneKey, args.tabId)
  const tab = tabId ? tabsById.get(tabId) : undefined
  const worktreeId = tab?.worktreeId
  const pane = parsePaneKey(args.paneKey)
  if (
    !tabId ||
    !tab ||
    !worktreeId ||
    (pane && (pane.tabId !== tabId || (tab.leafIds && !tab.leafIds.has(pane.leafId)))) ||
    (args.worktreeId !== undefined && args.worktreeId !== worktreeId)
  ) {
    return
  }
  const priority = args.priority + (activePaneKey(state, tabId) === args.paneKey ? 100 : 0)
  const key = tabId
  if ((candidates.get(key)?.priority ?? -1) >= priority) {
    return
  }
  const executionHostId = getExecutionHostIdForWorktree(state, worktreeId)
  candidates.set(key, {
    agent: args.agent,
    executionHostId,
    providerSession: args.providerSession,
    refresh: args.refresh,
    tabId,
    paneKey: args.paneKey,
    worktreeId,
    priority
  })
}

function liveCandidate(entry: AgentStatusEntry): Parameters<typeof registerCandidate>[4] {
  return {
    agent: entry.agentType,
    paneKey: entry.paneKey,
    priority: 30,
    providerSession: entry.providerSession,
    refresh: true,
    tabId: entry.tabId,
    worktreeId: entry.worktreeId
  }
}

function lastReportedCandidate(
  state: AppState,
  identity: AgentPaneConversationIdentity,
  tabsById: ReadonlyMap<string, ConversationTab>
): Parameters<typeof registerCandidate>[4] | null {
  const pane = parsePaneKey(identity.paneKey)
  const tab = pane ? tabsById.get(pane.tabId) : undefined
  const worktree = getIndexedWorktreeMap(selectWorktreesByRepo(state)).get(identity.worktreeId)
  const repo = worktree ? getIndexedRepoMap(state.repos).get(worktree.repoId) : undefined
  if (
    !pane ||
    tab?.worktreeId !== identity.worktreeId ||
    (tab.leafIds && !tab.leafIds.has(pane.leafId)) ||
    identity.executionHostId !== getExecutionHostIdForWorktree(state, identity.worktreeId) ||
    (repo !== undefined && identity.connectionId !== (repo.connectionId ?? null))
  ) {
    return null
  }
  return { ...identity, providerSession: identity.providerSession, priority: 0, refresh: false }
}

function conversationRecords<T>(records: Record<string, T> | undefined, paneKey?: string): T[] {
  const addressed = paneKey ? records?.[paneKey] : undefined
  return paneKey ? (addressed ? [addressed] : []) : Object.values(records ?? {})
}

/** Each tab's conversation: live, sleeping, then its last reported identity. */
export function collectAgentPaneConversations<Agent extends AgentType>(
  state: AppState,
  isAgent: (agent: AgentType | null | undefined) => agent is Agent,
  options: {
    /** Skip sleeping records: those remember a conversation after its agent exited. */
    runningAgentsOnly?: boolean
    includeLastReported?: boolean
    pane?: { worktreeId: string; paneKey: string }
    tab?: { worktreeId: string; tabId: string }
    /** A paired host that publishes a tab's session name is its only writer; an in-flight result rechecks this. */
    skipHostNamedTabs?: boolean
  } = {}
): AgentPaneConversation<Agent>[] {
  const addressed = options.pane
    ? {
        worktreeId: options.pane.worktreeId,
        tabId: tabIdFromPaneKey(
          options.pane.paneKey,
          state.agentStatusByPaneKey.get(options.pane.paneKey)?.tabId ??
            state.sleepingAgentSessionsByPaneKey[options.pane.paneKey]?.tabId
        )
      }
    : options.tab
  // A viewed teammate's panes are theirs: this window names and titles none of them.
  const partitions = addressed
    ? isPersonWorkspaceKey(addressed.worktreeId)
      ? []
      : [
          [
            addressed.worktreeId,
            (state.tabsByWorktree[addressed.worktreeId] ?? []).filter(
              (tab) => tab.id === addressed.tabId
            )
          ] as const
        ]
    : ownWorkspaceEntries(state.tabsByWorktree)
  const tabsById = new Map<string, ConversationTab>()
  for (const [worktreeId, tabs] of partitions) {
    for (const tab of tabs) {
      const root = state.terminalLayoutsByTabId[tab.id]?.root
      tabsById.set(tab.id, {
        ...tab,
        worktreeId,
        ...(root ? { leafIds: new Set(collectLayoutLeafIdsInOrder(root)) } : {})
      })
    }
  }
  const records = <T>(record: Record<string, T> | undefined) =>
    conversationRecords(record, options.pane?.paneKey)
  const candidates = new Map<string, RequestCandidate<Agent>>()
  const sleeping = options.runningAgentsOnly ? [] : records(state.sleepingAgentSessionsByPaneKey)

  if (!options.runningAgentsOnly || options.includeLastReported) {
    for (const identity of records(state.agentConversationsByPaneKey)) {
      if (!isAgent(identity.agent) || !identity.providerSession?.id) {
        continue
      }
      const candidate = lastReportedCandidate(state, identity, tabsById)
      if (candidate) {
        registerCandidate(state, tabsById, candidates, isAgent, candidate)
      }
    }
  }

  for (const record of sleeping) {
    registerCandidate(state, tabsById, candidates, isAgent, {
      agent: record.agent,
      paneKey: record.paneKey,
      priority: 20,
      providerSession: record.providerSession,
      refresh: false,
      tabId: record.tabId,
      worktreeId: record.worktreeId
    })
  }
  const live = options.pane
    ? [state.agentStatusByPaneKey.get(options.pane.paneKey)].filter(
        (entry): entry is NonNullable<typeof entry> => entry !== undefined
      )
    : state.agentStatusByPaneKey.values()
  for (const entry of live) {
    registerCandidate(state, tabsById, candidates, isAgent, liveCandidate(entry))
  }

  return [...candidates.values()]
    .filter((candidate) => !options.pane || candidate.paneKey === options.pane.paneKey)
    .filter(
      (candidate) =>
        !options.skipHostNamedTabs || !tabsById.get(candidate.tabId)?.sessionTitleFromHost
    )
    .map(({ priority: _priority, ...request }) => request)
}

export function resolvePaneAgentConversation<Agent extends AgentType>(
  state: AppState,
  pane: { worktreeId: string; paneKey: string },
  isAgent: (agent: AgentType | null | undefined) => agent is Agent
): AgentPaneConversation<Agent> | null {
  return collectAgentPaneConversations(state, isAgent, { pane, runningAgentsOnly: true })[0] ?? null
}

/** One pane's conversation survives occupancy cleanup after its agent exits. */
export function resolvePaneLastAgentConversation<Agent extends AgentType>(
  state: AppState,
  pane: { worktreeId: string; paneKey: string },
  isAgent: (agent: AgentType | null | undefined) => agent is Agent
): AgentPaneConversation<Agent> | null {
  return (
    collectAgentPaneConversations(state, isAgent, {
      pane,
      runningAgentsOnly: true,
      includeLastReported: true
    })[0] ?? null
  )
}
