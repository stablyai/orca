import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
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

export function sameWorkspaceOwnerFact(
  left: WorkspaceOwnerFact | undefined,
  right: WorkspaceOwnerFact
): boolean {
  return (
    left !== undefined && left.hostId === right.hostId && left.connectionId === right.connectionId
  )
}

export function collectDirtyConversationTabs(args: {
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
}): Set<string> | null {
  const {
    state,
    prev,
    includeLastReported,
    skipHostNamedTabs,
    sleepingIndex,
    conversationIndex,
    byTabId,
    worktreeIdByCandidateTabId,
    candidateTabIdsByWorktreeId,
    ownerFactByWorktreeId,
    hasCandidateForTab
  } = args
  const dirty = new Set<string>()
  const addAll = (diff: ReadonlySet<string> | null): boolean => {
    if (diff === null) {
      return false
    }
    for (const tabId of diff) {
      dirty.add(tabId)
    }
    return true
  }

  if (
    state.agentStatusByPaneKey !== prev.agentStatusByPaneKey &&
    !addAll(state.agentStatusByPaneKey.sessionTabChangesSince(prev.agentStatusByPaneKey))
  ) {
    return null
  }
  if (
    sleepingIndex &&
    state.sleepingAgentSessionsByPaneKey !== prev.sleepingAgentSessionsByPaneKey &&
    !addAll(sleepingIndex.sync(state.sleepingAgentSessionsByPaneKey))
  ) {
    return null
  }
  if (
    conversationIndex &&
    state.agentConversationsByPaneKey !== prev.agentConversationsByPaneKey &&
    !addAll(conversationIndex.sync(state.agentConversationsByPaneKey))
  ) {
    return null
  }
  if (state.tabsByWorktree !== prev.tabsByWorktree) {
    const tabChanges = readTabMapChanges(state.tabsByWorktree, prev.tabsByWorktree)
    if (tabChanges?.kind !== 'addressed') {
      return null
    }
    for (const tabId of tabChanges.tabIds) {
      if (
        !byTabId.has(tabId) &&
        !worktreeIdByCandidateTabId.has(tabId) &&
        !hasCandidateForTab(state, tabId)
      ) {
        continue
      }
      const prevOwner = worktreeIdByCandidateTabId.get(tabId)
      const nextOwner = getTerminalTabOwnerWorktreeId(state.tabsByWorktree, tabId)
      if (prevOwner !== undefined && nextOwner === prevOwner) {
        if (!skipHostNamedTabs) {
          continue
        }
        const prevTab = findLastTabWithId(prev.tabsByWorktree, prevOwner, tabId)
        const nextTab = findLastTabWithId(state.tabsByWorktree, nextOwner, tabId)
        if (Boolean(prevTab?.sessionTitleFromHost) === Boolean(nextTab?.sessionTitleFromHost)) {
          continue
        }
      }
      dirty.add(tabId)
    }
  }
  if (state.terminalLayoutsByTabId !== prev.terminalLayoutsByTabId) {
    const layoutChanges = readRecordChanges(
      state.terminalLayoutsByTabId,
      prev.terminalLayoutsByTabId
    )
    if (layoutChanges?.kind !== 'addressed') {
      return null
    }
    for (const tabId of layoutChanges.keys) {
      if (
        !byTabId.has(tabId) &&
        !worktreeIdByCandidateTabId.has(tabId) &&
        !hasCandidateForTab(state, tabId)
      ) {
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
  }
  const nonActiveChanged = nonActiveOwnerInputsChanged(state, prev)
  if (nonActiveChanged || activeOwnerInputsChanged(state, prev)) {
    const worktrees: Iterable<string | null | undefined> = nonActiveChanged
      ? candidateTabIdsByWorktreeId.keys()
      : [prev.activeWorktreeId, state.activeWorktreeId]
    for (const worktreeId of worktrees) {
      const tabs = worktreeId ? candidateTabIdsByWorktreeId.get(worktreeId) : undefined
      if (!worktreeId || !tabs || tabs.size === 0) {
        continue
      }
      const nextFact = computeWorkspaceOwnerFact(state, worktreeId, includeLastReported)
      if (!sameWorkspaceOwnerFact(ownerFactByWorktreeId.get(worktreeId), nextFact)) {
        ownerFactByWorktreeId.set(worktreeId, nextFact)
        for (const tabId of tabs) {
          dirty.add(tabId)
        }
      }
    }
  }
  return dirty
}
