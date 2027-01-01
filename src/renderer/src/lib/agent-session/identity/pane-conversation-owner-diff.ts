import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import {
  readRecordChanges,
  readTabMapChanges
} from '@/store/record-transitions/keyed-record-change-reads'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { getIndexedWorktreeMap } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { getTerminalTabOwnerWorktreeId } from '@/store/terminals/ownership/terminal-tab-owner-index'
import type { AppState } from '@/store/types'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { worktreeOwnerRowsTokenOf } from '../../workspace/ownership/worktree-owner-rows-token'
import type { AiVaultTitleRequestInputs } from '../history/title-sync/ai-vault-tab-title-request-inputs'
import type { PaneRecordTabIndex } from './pane-conversation-record-index'
import { findLastTabWithId, type AgentPaneConversation } from './pane-tab-conversation-resolution'

export type WorkspaceOwnerFact = {
  hostId: ExecutionHostId
  connectionId: string | null | undefined
}

export function sameAgentPaneConversation<Agent extends AgentType>(
  left: AgentPaneConversation<Agent> | undefined,
  right: AgentPaneConversation<Agent> | null
): boolean {
  if (!left && !right) {
    return true
  }
  if (!left || !right) {
    return false
  }
  return (
    left.agent === right.agent &&
    left.executionHostId === right.executionHostId &&
    left.refresh === right.refresh &&
    left.tabId === right.tabId &&
    left.paneKey === right.paneKey &&
    left.worktreeId === right.worktreeId &&
    left.providerSession.key === right.providerSession.key &&
    left.providerSession.id === right.providerSession.id &&
    left.providerSession.transcriptPath === right.providerSession.transcriptPath
  )
}

export function nonActiveOwnerInputsChanged(
  current: AiVaultTitleRequestInputs,
  previous: AiVaultTitleRequestInputs
): boolean {
  return (
    current.repos !== previous.repos ||
    worktreeOwnerRowsTokenOf(selectWorktreesByRepo(current)) !==
      worktreeOwnerRowsTokenOf(selectWorktreesByRepo(previous)) ||
    selectDetectedWorktreesByRepo(current) !== selectDetectedWorktreesByRepo(previous) ||
    selectFolderWorkspaces(current) !== selectFolderWorkspaces(previous) ||
    current.projectGroups !== previous.projectGroups ||
    current.settings !== previous.settings ||
    current.restoredRuntimeHostIdByWorkspaceSessionKey !==
      previous.restoredRuntimeHostIdByWorkspaceSessionKey ||
    current.runtimeEnvironments !== previous.runtimeEnvironments ||
    current.runtimeEnvironmentCatalogHydrated !== previous.runtimeEnvironmentCatalogHydrated ||
    current.removedRuntimeEnvironmentIds !== previous.removedRuntimeEnvironmentIds
  )
}

export function activeOwnerInputsChanged(
  current: AiVaultTitleRequestInputs,
  previous: AiVaultTitleRequestInputs
): boolean {
  return (
    current.activeWorktreeId !== previous.activeWorktreeId ||
    current.activeWorkspaceExecutionHostId !== previous.activeWorkspaceExecutionHostId
  )
}

export function computeWorkspaceOwnerFact(
  state: AppState,
  worktreeId: string,
  includeConnectionId: boolean
): WorkspaceOwnerFact {
  const hostId = getExecutionHostIdForWorktree(state, worktreeId)
  if (!includeConnectionId) {
    return { hostId, connectionId: undefined }
  }
  const worktree = getIndexedWorktreeMap(selectWorktreesByRepo(state)).get(worktreeId)
  const repo = worktree ? getIndexedRepoMap(state.repos).get(worktree.repoId) : undefined
  return {
    hostId,
    connectionId: repo === undefined ? undefined : (repo.connectionId ?? null)
  }
}

function sameWorkspaceOwnerFact(
  left: WorkspaceOwnerFact | undefined,
  right: WorkspaceOwnerFact
): boolean {
  return (
    left !== undefined && left.hostId === right.hostId && left.connectionId === right.connectionId
  )
}

type DirtyTabsQuery = {
  state: AppState
  prev: AiVaultTitleRequestInputs
  includeLastReported: boolean
  skipHostNamedTabs: boolean
  sleepingIndex: PaneRecordTabIndex<AppState['sleepingAgentSessionsByPaneKey'][string]> | null
  conversationIndex: PaneRecordTabIndex<AppState['agentConversationsByPaneKey'][string]> | null
  byTabId: ReadonlyMap<string, unknown>
  worktreeIdByCandidateTabId: ReadonlyMap<string, string>
  candidateTabIdsByWorktreeId: ReadonlyMap<string, ReadonlySet<string>>
  ownerFactByWorktreeId: Map<string, WorkspaceOwnerFact>
  hasCandidateForTab: (state: AppState, tabId: string) => boolean
}

/** False when `tabIds` is null: the index cannot say which tabs changed. */
function addTabs(dirty: Set<string>, tabIds: ReadonlySet<string> | null): boolean {
  if (tabIds === null) {
    return false
  }
  for (const tabId of tabIds) {
    dirty.add(tabId)
  }
  return true
}

function mayHoldConversation(query: DirtyTabsQuery, tabId: string): boolean {
  return (
    query.byTabId.has(tabId) ||
    query.worktreeIdByCandidateTabId.has(tabId) ||
    query.hasCandidateForTab(query.state, tabId)
  )
}

/** Whether the tab is still in the same workspace and its host still does, or does not, name it. */
function keepsOwnerAndNaming(query: DirtyTabsQuery, tabId: string): boolean {
  const { state, prev } = query
  const prevOwner = query.worktreeIdByCandidateTabId.get(tabId)
  const nextOwner = getTerminalTabOwnerWorktreeId(state.tabsByWorktree, tabId)
  if (prevOwner === undefined || nextOwner !== prevOwner) {
    return false
  }
  if (!query.skipHostNamedTabs) {
    return true
  }
  const prevTab = findLastTabWithId(prev.tabsByWorktree, prevOwner, tabId)
  const nextTab = findLastTabWithId(state.tabsByWorktree, nextOwner, tabId)
  return Boolean(prevTab?.sessionTitleFromHost) === Boolean(nextTab?.sessionTitleFromHost)
}

function addMovedTabs(dirty: Set<string>, query: DirtyTabsQuery): boolean {
  const { state, prev } = query
  if (state.tabsByWorktree === prev.tabsByWorktree) {
    return true
  }
  const changes = readTabMapChanges(state.tabsByWorktree, prev.tabsByWorktree)
  if (changes?.kind !== 'addressed') {
    return false
  }
  for (const tabId of changes.tabIds) {
    if (mayHoldConversation(query, tabId) && !keepsOwnerAndNaming(query, tabId)) {
      dirty.add(tabId)
    }
  }
  return true
}

function addRearrangedTabs(dirty: Set<string>, query: DirtyTabsQuery): boolean {
  const { state, prev } = query
  if (state.terminalLayoutsByTabId === prev.terminalLayoutsByTabId) {
    return true
  }
  const changes = readRecordChanges(state.terminalLayoutsByTabId, prev.terminalLayoutsByTabId)
  if (changes?.kind !== 'addressed') {
    return false
  }
  for (const tabId of changes.keys) {
    if (!mayHoldConversation(query, tabId)) {
      continue
    }
    const prevLayout = prev.terminalLayoutsByTabId[tabId]
    const nextLayout = state.terminalLayoutsByTabId[tabId]
    if (
      prevLayout?.root !== nextLayout?.root ||
      prevLayout?.activeLeafId !== nextLayout?.activeLeafId
    ) {
      dirty.add(tabId)
    }
  }
  return true
}

/** Also stores the new facts, so the next call compares with them. */
function refreshOwnerFacts(dirty: Set<string>, query: DirtyTabsQuery): void {
  const { state, prev, candidateTabIdsByWorktreeId, ownerFactByWorktreeId } = query
  const nonActiveChanged = nonActiveOwnerInputsChanged(state, prev)
  if (!nonActiveChanged && !activeOwnerInputsChanged(state, prev)) {
    return
  }
  const worktrees: Iterable<string | null | undefined> = nonActiveChanged
    ? candidateTabIdsByWorktreeId.keys()
    : [prev.activeWorktreeId, state.activeWorktreeId]
  for (const worktreeId of worktrees) {
    const tabs = worktreeId ? candidateTabIdsByWorktreeId.get(worktreeId) : undefined
    if (!worktreeId || !tabs || tabs.size === 0) {
      continue
    }
    const nextFact = computeWorkspaceOwnerFact(state, worktreeId, query.includeLastReported)
    if (!sameWorkspaceOwnerFact(ownerFactByWorktreeId.get(worktreeId), nextFact)) {
      ownerFactByWorktreeId.set(worktreeId, nextFact)
      addTabs(dirty, tabs)
    }
  }
}

/** Null when a change names no tabs, so every tab has to be read again. */
export function collectDirtyConversationTabs(query: DirtyTabsQuery): Set<string> | null {
  const { state, prev, sleepingIndex, conversationIndex } = query
  const dirty = new Set<string>()
  if (
    state.agentStatusByPaneKey !== prev.agentStatusByPaneKey &&
    !addTabs(dirty, state.agentStatusByPaneKey.sessionTabChangesSince(prev.agentStatusByPaneKey))
  ) {
    return null
  }
  if (
    sleepingIndex &&
    state.sleepingAgentSessionsByPaneKey !== prev.sleepingAgentSessionsByPaneKey &&
    !addTabs(dirty, sleepingIndex.sync(state.sleepingAgentSessionsByPaneKey))
  ) {
    return null
  }
  if (
    conversationIndex &&
    state.agentConversationsByPaneKey !== prev.agentConversationsByPaneKey &&
    !addTabs(dirty, conversationIndex.sync(state.agentConversationsByPaneKey))
  ) {
    return null
  }
  if (!addMovedTabs(dirty, query) || !addRearrangedTabs(dirty, query)) {
    return null
  }
  refreshOwnerFacts(dirty, query)
  return dirty
}
