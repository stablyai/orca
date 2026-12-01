import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { getTerminalTabOwnerWorktreeId } from '@/store/terminals/ownership/terminal-tab-owner-index'
import type { AppState } from '@/store/types'
import {
  aiVaultTitleRequestInputs,
  type AiVaultTitleRequestInputs
} from '../history/title-sync/ai-vault-tab-title-request-inputs'
import {
  collectDirtyConversationTabs,
  computeWorkspaceOwnerFact,
  sameAgentPaneConversation,
  type WorkspaceOwnerFact
} from './pane-conversation-owner-diff'
import { createPaneRecordTabIndex } from './pane-conversation-record-index'
import {
  conversationIdentityTabId,
  findLastTabWithId,
  resolveTabAgentPaneConversation,
  sleepingRecordTabId,
  type AgentPaneConversation,
  type TabConversationRecordSources
} from './pane-tab-conversation-resolution'

const EMPTY_STRING_SET: ReadonlySet<string> = new Set()

export type AgentPaneConversationIndexOptions = {
  runningAgentsOnly?: boolean
  includeLastReported?: boolean
  skipHostNamedTabs?: boolean
}

export type AgentPaneConversationSyncResult = {
  changed: boolean
  /** Exact set of tab IDs whose resolved conversation changed, or null after a full resync. */
  changedTabIds: ReadonlySet<string> | null
}

export type AgentPaneConversationIndex<Agent extends AgentType> = {
  sync(state: AppState): AgentPaneConversationSyncResult
  list(): AgentPaneConversation<Agent>[]
  getByTabId(tabId: string): AgentPaneConversation<Agent> | undefined
  readonly byTabId: ReadonlyMap<string, AgentPaneConversation<Agent>>
  worktreeIds(): Iterable<string>
  hasAnyForHosts(hosts: ReadonlySet<string>): boolean
  readonly initialized: boolean
  readonly size: number
  clear(): void
}

function hasAnyItem(items: Iterable<string>): boolean {
  for (const _item of items) {
    return true
  }
  return false
}

function addToBucket(map: Map<string, Set<string>>, key: string, value: string): void {
  let bucket = map.get(key)
  if (!bucket) {
    bucket = new Set()
    map.set(key, bucket)
  }
  bucket.add(value)
}

function removeFromBucket(map: Map<string, Set<string>>, key: string, value: string): boolean {
  const bucket = map.get(key)
  if (!bucket) {
    return false
  }
  bucket.delete(value)
  if (bucket.size === 0) {
    map.delete(key)
    return true
  }
  return false
}

/**
 * Incremental keyed index of per-tab agent pane conversations.
 * Updates only dirty tabs/workspaces on status, sleeping, last-reported, tab, layout, or owner changes.
 */
export function createAgentPaneConversationIndex<Agent extends AgentType>(
  isAgent: (agent: AgentType | null | undefined) => agent is Agent,
  options: AgentPaneConversationIndexOptions = {}
): AgentPaneConversationIndex<Agent> {
  const includeSleeping = !options.runningAgentsOnly
  const includeLastReported = !options.runningAgentsOnly || Boolean(options.includeLastReported)
  const skipHostNamedTabs = Boolean(options.skipHostNamedTabs)

  const sleepingIndex = includeSleeping
    ? createPaneRecordTabIndex<AppState['sleepingAgentSessionsByPaneKey'][string]>(
        sleepingRecordTabId
      )
    : null
  const conversationIndex = includeLastReported
    ? createPaneRecordTabIndex<AppState['agentConversationsByPaneKey'][string]>(
        conversationIdentityTabId
      )
    : null

  let previousInputs: AiVaultTitleRequestInputs | null = null
  const byTabId = new Map<string, AgentPaneConversation<Agent>>()
  const tabIdsByWorktreeId = new Map<string, Set<string>>()
  const candidateTabIdsByWorktreeId = new Map<string, Set<string>>()
  const worktreeIdByCandidateTabId = new Map<string, string>()
  const ownerFactByWorktreeId = new Map<string, WorkspaceOwnerFact>()
  let cachedList: AgentPaneConversation<Agent>[] | null = null

  const detachCandidateTab = (tabId: string): void => {
    const prevWorktreeId = worktreeIdByCandidateTabId.get(tabId)
    if (!prevWorktreeId) {
      return
    }
    worktreeIdByCandidateTabId.delete(tabId)
    if (removeFromBucket(candidateTabIdsByWorktreeId, prevWorktreeId, tabId)) {
      ownerFactByWorktreeId.delete(prevWorktreeId)
    }
  }

  const attachCandidateTab = (state: AppState, tabId: string, worktreeId: string): void => {
    const prevWorktreeId = worktreeIdByCandidateTabId.get(tabId)
    if (prevWorktreeId === worktreeId) {
      return
    }
    if (prevWorktreeId) {
      detachCandidateTab(tabId)
    }
    worktreeIdByCandidateTabId.set(tabId, worktreeId)
    addToBucket(candidateTabIdsByWorktreeId, worktreeId, tabId)
    if (!ownerFactByWorktreeId.has(worktreeId)) {
      ownerFactByWorktreeId.set(
        worktreeId,
        computeWorkspaceOwnerFact(state, worktreeId, includeLastReported)
      )
    }
  }

  const hasCandidateForTab = (state: AppState, tabId: string): boolean =>
    hasAnyItem(state.agentStatusByPaneKey.sessionKeysForTab(tabId)) ||
    Boolean(
      sleepingIndex &&
      hasAnyItem(sleepingIndex.keysForTab(state.sleepingAgentSessionsByPaneKey, tabId))
    ) ||
    Boolean(
      conversationIndex &&
      hasAnyItem(conversationIndex.keysForTab(state.agentConversationsByPaneKey, tabId))
    )

  const makeSources = (state: AppState): TabConversationRecordSources => ({
    sleepingKeysForTab: (tabId) =>
      sleepingIndex
        ? sleepingIndex.keysForTab(state.sleepingAgentSessionsByPaneKey, tabId)
        : EMPTY_STRING_SET,
    conversationKeysForTab: (tabId) =>
      conversationIndex
        ? conversationIndex.keysForTab(state.agentConversationsByPaneKey, tabId)
        : EMPTY_STRING_SET
  })

  const reconcileTab = (
    state: AppState,
    tabId: string,
    sources: TabConversationRecordSources
  ): boolean => {
    const worktreeId = getTerminalTabOwnerWorktreeId(state.tabsByWorktree, tabId)
    const tab = worktreeId ? findLastTabWithId(state.tabsByWorktree, worktreeId, tabId) : undefined
    const hasCandidate = Boolean(tab && worktreeId && hasCandidateForTab(state, tabId))
    if (hasCandidate && worktreeId) {
      attachCandidateTab(state, tabId, worktreeId)
    } else {
      detachCandidateTab(tabId)
    }
    const next =
      hasCandidate && tab && worktreeId
        ? resolveTabAgentPaneConversation(
            state,
            tab,
            worktreeId,
            isAgent,
            {
              runningAgentsOnly: options.runningAgentsOnly,
              includeLastReported: options.includeLastReported,
              skipHostNamedTabs
            },
            sources
          )
        : null
    const prev = byTabId.get(tabId)
    if (sameAgentPaneConversation(prev, next)) {
      return false
    }
    if (prev) {
      removeFromBucket(tabIdsByWorktreeId, prev.worktreeId, tabId)
    }
    if (next) {
      byTabId.set(tabId, next)
      addToBucket(tabIdsByWorktreeId, next.worktreeId, tabId)
    } else {
      byTabId.delete(tabId)
    }
    return true
  }

  const fullResync = (state: AppState, isColdStart: boolean): AgentPaneConversationSyncResult => {
    const previousResolved = isColdStart ? null : new Map(byTabId)
    byTabId.clear()
    tabIdsByWorktreeId.clear()
    candidateTabIdsByWorktreeId.clear()
    worktreeIdByCandidateTabId.clear()
    ownerFactByWorktreeId.clear()
    cachedList = null
    sleepingIndex?.sync(state.sleepingAgentSessionsByPaneKey)
    conversationIndex?.sync(state.agentConversationsByPaneKey)
    const sources = makeSources(state)
    // Preserve base candidate order: last-reported, then sleeping, then live.
    const candidateTabIds = new Set<string>()
    if (conversationIndex) {
      for (const tabId of conversationIndex.tabIds(state.agentConversationsByPaneKey)) {
        candidateTabIds.add(tabId)
      }
    }
    if (sleepingIndex) {
      for (const tabId of sleepingIndex.tabIds(state.sleepingAgentSessionsByPaneKey)) {
        candidateTabIds.add(tabId)
      }
    }
    for (const tabId of state.agentStatusByPaneKey.sessionTabIds()) {
      candidateTabIds.add(tabId)
    }
    for (const tabId of candidateTabIds) {
      reconcileTab(state, tabId, sources)
    }
    previousInputs = aiVaultTitleRequestInputs(state)
    if (isColdStart || !previousResolved) {
      return { changed: true, changedTabIds: null }
    }
    let changed = previousResolved.size !== byTabId.size
    if (!changed) {
      for (const [tabId, entry] of byTabId) {
        if (!sameAgentPaneConversation(previousResolved.get(tabId), entry)) {
          changed = true
          break
        }
      }
    }
    return { changed, changedTabIds: null }
  }

  return {
    sync(state) {
      if (!previousInputs) {
        return fullResync(state, true)
      }
      const dirty = collectDirtyConversationTabs({
        state,
        prev: previousInputs,
        includeLastReported,
        skipHostNamedTabs,
        sleepingIndex,
        conversationIndex,
        byTabId,
        worktreeIdByCandidateTabId,
        candidateTabIdsByWorktreeId,
        ownerFactByWorktreeId,
        hasCandidateForTab
      })
      if (dirty === null) {
        return fullResync(state, false)
      }
      previousInputs = aiVaultTitleRequestInputs(state)
      if (dirty.size === 0) {
        return { changed: false, changedTabIds: EMPTY_STRING_SET }
      }
      const sources = makeSources(state)
      let changed = false
      let changedTabIds: Set<string> | null = null
      for (const tabId of dirty) {
        if (reconcileTab(state, tabId, sources)) {
          changed = true
          ;(changedTabIds ??= new Set()).add(tabId)
        }
      }
      if (changed) {
        cachedList = null
      }
      return { changed, changedTabIds: changedTabIds ?? EMPTY_STRING_SET }
    },
    list() {
      cachedList ??= [...byTabId.values()]
      return cachedList
    },
    getByTabId: (tabId) => byTabId.get(tabId),
    byTabId,
    worktreeIds: () => tabIdsByWorktreeId.keys(),
    hasAnyForHosts(hosts) {
      for (const conversation of byTabId.values()) {
        if (hosts.has(conversation.executionHostId)) {
          return true
        }
      }
      return false
    },
    get initialized() {
      return previousInputs !== null
    },
    get size() {
      return byTabId.size
    },
    clear() {
      previousInputs = null
      byTabId.clear()
      tabIdsByWorktreeId.clear()
      candidateTabIdsByWorktreeId.clear()
      worktreeIdByCandidateTabId.clear()
      ownerFactByWorktreeId.clear()
      cachedList = null
      sleepingIndex?.clear()
      conversationIndex?.clear()
    }
  }
}
