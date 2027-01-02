import type { AgentProviderSessionMetadata } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type {
  TerminalPaneLayoutNode,
  TerminalTab
} from '#shared/workspace-layout/terminal-tab-types'
import { collectLayoutLeafIdsInOrder } from '#shared/workspace-layout/terminal-topology/terminal-pane-tree'
import {
  findIndexedWorktreeOwnerForHost,
  findIndexedWorktrees
} from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import { findRepoOfWorktree } from '@/store/repos/repo-host-identity'
import type { AgentPaneConversationIdentity } from '@/store/slices/agent-status/conversation/agent-pane-conversation'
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

type ResolveTabConversationOptions = {
  runningAgentsOnly?: boolean
  includeLastReported?: boolean
  skipHostNamedTabs?: boolean
  paneKey?: string
}

type ConversationCandidate<Agent extends AgentType> = Pick<
  AgentPaneConversation<Agent>,
  'agent' | 'paneKey' | 'providerSession' | 'refresh'
> & { tabId?: string; worktreeId?: string; reportedBy?: AgentPaneConversationIdentity }

type IsAgent<Agent extends AgentType> = (agent: AgentType | null | undefined) => agent is Agent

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

function liveCandidate<Agent extends AgentType>(
  state: AppState,
  key: string,
  isAgent: IsAgent<Agent>
): ConversationCandidate<Agent> | null {
  const entry = state.agentStatusByPaneKey.get(key)
  if (!entry || !isAgent(entry.agentType) || !entry.providerSession?.id) {
    return null
  }
  const { agentType: agent, paneKey, providerSession, tabId, worktreeId } = entry
  return { agent, paneKey, providerSession, refresh: true, tabId, worktreeId }
}

function sleepingCandidate<Agent extends AgentType>(
  state: AppState,
  key: string,
  isAgent: IsAgent<Agent>
): ConversationCandidate<Agent> | null {
  const record = state.sleepingAgentSessionsByPaneKey[key]
  if (!record || !isAgent(record.agent) || !record.providerSession?.id) {
    return null
  }
  const { agent, paneKey, providerSession, tabId, worktreeId } = record
  return { agent, paneKey, providerSession, refresh: false, tabId, worktreeId }
}

function lastReportedCandidate<Agent extends AgentType>(
  state: AppState,
  key: string,
  isAgent: IsAgent<Agent>,
  worktreeId: string
): ConversationCandidate<Agent> | null {
  const identity = state.agentConversationsByPaneKey?.[key]
  if (
    !identity ||
    !isAgent(identity.agent) ||
    !identity.providerSession?.id ||
    identity.worktreeId !== worktreeId
  ) {
    return null
  }
  const { agent, paneKey, providerSession } = identity
  return { agent, paneKey, providerSession, refresh: false, worktreeId, reportedBy: identity }
}

function once<T>(read: () => T): () => T {
  let result: { value: T } | undefined
  return () => (result ??= { value: read() }).value
}

export type WorktreeRepoResolution =
  | { kind: 'resolved'; repo: Repo }
  | { kind: 'none' }
  | { kind: 'unresolved' }

/** The repo row registered for `worktreeId` on `hostId`, never another host's same-id row. */
export function resolveWorktreeRepoForHost(
  state: Pick<AppState, 'repos' | 'worktreesByRepo'>,
  worktreeId: string,
  hostId: ExecutionHostId
): WorktreeRepoResolution {
  const worktreesByRepo = selectWorktreesByRepo(state)
  const hostWorktree = findIndexedWorktreeOwnerForHost(worktreesByRepo, worktreeId, hostId)
  if (hostWorktree) {
    const repoRows = getIndexedReposById(state.repos, hostWorktree.repoId)
    const repo = findRepoOfWorktree(repoRows, hostWorktree)
    if (repo) {
      return { kind: 'resolved', repo }
    }
    return repoRows.length === 0 ? { kind: 'none' } : { kind: 'unresolved' }
  }
  const allWorktrees = findIndexedWorktrees(worktreesByRepo, worktreeId)
  if (allWorktrees.length === 0) {
    return { kind: 'none' }
  }
  const only = allWorktrees.length === 1 ? allWorktrees[0] : undefined
  // Legacy hostless rows follow the single repo they point at; twins never guess.
  if (only && !only.hostId && !only.runtimeOwnerEnvironmentId?.trim()) {
    const repoRows = getIndexedReposById(state.repos, only.repoId)
    if (repoRows.length === 1 && getRepoExecutionHostId(repoRows[0]) === hostId) {
      return { kind: 'resolved', repo: repoRows[0] }
    }
  }
  return { kind: 'unresolved' }
}

/** Resolves one tab's conversation: the active pane first, then live, sleeping and last-reported panes. */
export function resolveTabAgentPaneConversation<Agent extends AgentType>(
  state: AppState,
  tab: TerminalTab,
  worktreeId: string,
  isAgent: IsAgent<Agent>,
  options: ResolveTabConversationOptions = {},
  sources: TabConversationRecordSources
): AgentPaneConversation<Agent> | null {
  if (options.skipHostNamedTabs && tab.sessionTitleFromHost) {
    return null
  }
  const leafIds = getLayoutLeafIds(state.terminalLayoutsByTabId[tab.id]?.root)
  const activeKey = activePaneKey(state, tab.id)
  const onlyPane = options.paneKey ? [options.paneKey] : null

  const hostId = once(() => getExecutionHostIdForWorktree(state, worktreeId))
  const repoMatch = once(() => resolveWorktreeRepoForHost(state, worktreeId, hostId()))
  // Without a repo, as in a folder workspace, any connection counts.
  const isOnReportedHost = (identity: AgentPaneConversationIdentity): boolean => {
    if (identity.executionHostId !== hostId()) {
      return false
    }
    const match = repoMatch()
    if (match.kind === 'unresolved') {
      return false
    }
    return match.kind === 'none' || (match.repo.connectionId ?? null) === identity.connectionId
  }

  const fitsTabAndWorkspace = (candidate: ConversationCandidate<Agent>): boolean => {
    const pane = parsePaneKey(candidate.paneKey)
    return (
      (candidate.tabId?.trim() || pane?.tabId) === tab.id &&
      (!pane || (pane.tabId === tab.id && (!leafIds || leafIds.has(pane.leafId)))) &&
      (candidate.worktreeId === undefined || candidate.worktreeId === worktreeId) &&
      (!candidate.reportedBy || isOnReportedHost(candidate.reportedBy))
    )
  }

  const isActive = (candidate: ConversationCandidate<Agent> | null): boolean =>
    candidate !== null && candidate.paneKey === activeKey
  // With no active pane to wait for, the first candidate stays.
  const isFinal = (candidate: ConversationCandidate<Agent> | null): boolean =>
    candidate !== null && (activeKey === null || isActive(candidate))
  const choose = (
    current: ConversationCandidate<Agent> | null,
    paneKeys: Iterable<string>,
    candidateFor: (
      key: string,
      chosen: ConversationCandidate<Agent> | null
    ) => ConversationCandidate<Agent> | null
  ): ConversationCandidate<Agent> | null => {
    let chosen = current
    for (const key of paneKeys) {
      if (isFinal(chosen)) {
        break
      }
      const candidate = candidateFor(key, chosen)
      if (candidate && (!chosen || isActive(candidate)) && fitsTabAndWorkspace(candidate)) {
        chosen = candidate
      }
    }
    return chosen
  }

  const liveKeys = onlyPane ?? state.agentStatusByPaneKey.sessionKeysForTab(tab.id)
  let winner = choose(null, liveKeys, (key) => liveCandidate(state, key, isAgent))
  // Not isFinal: reading these keys also syncs a shared index, whose order callers can see.
  if (!options.runningAgentsOnly && !isActive(winner)) {
    const sleepingKeys = onlyPane ?? sources.sleepingKeysForTab(tab.id)
    winner = choose(winner, sleepingKeys, (key) => sleepingCandidate(state, key, isAgent))
  }
  if ((!options.runningAgentsOnly || options.includeLastReported) && !isFinal(winner)) {
    const reportedKeys = onlyPane ?? sources.conversationKeysForTab(tab.id)
    winner = choose(winner, reportedKeys, (key, chosen) =>
      chosen && key !== activeKey ? null : lastReportedCandidate(state, key, isAgent, worktreeId)
    )
  }

  if (!winner || (options.paneKey && winner.paneKey !== options.paneKey)) {
    return null
  }
  const { agent, paneKey, providerSession, refresh } = winner
  return {
    agent,
    executionHostId: hostId(),
    providerSession,
    refresh,
    tabId: tab.id,
    paneKey,
    worktreeId
  }
}
