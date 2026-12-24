import { relayedWslHostsSnapshot } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { remoteRowContextsFor } from '@/runtime/agent-orchestration/remote-row-orchestration'
import {
  movedAgentSenderChannels,
  samePublishingHosts
} from '@/runtime/native-chat/agent-senders/agent-sender-index'
import { sameStructuredAgentSessionOwnerInputs } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { readTabMapChanges } from '../../../record-transitions/keyed-record-change-reads'
import type { AppState } from '../../../types'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '../../../workspaces/catalog/workspace-record-fields'
import type { AgentStatusChange } from '../contracts/agent-status-contract'
import type { AgentStatusProjectionState } from './agent-status-projection-state'
import type { AgentStatusProjectionInputs } from './agent-status-projection-inputs'

function hasUnifiedAgentSessionTabChange(
  previous: AppState['unifiedTabsByWorktree'],
  current: AppState['unifiedTabsByWorktree']
): boolean {
  if (previous === current) {
    return false
  }
  const diff = readTabMapChanges(current, previous)
  if (diff?.kind !== 'addressed') {
    return true
  }
  for (const worktreeId of diff.workspaceIds) {
    for (const tab of previous[worktreeId] ?? []) {
      if (tab.contentType === 'agent-session' && diff.tabIds.has(tab.id)) {
        return true
      }
    }
    for (const tab of current[worktreeId] ?? []) {
      if (tab.contentType === 'agent-session' && diff.tabIds.has(tab.id)) {
        return true
      }
    }
  }
  return false
}

/** True when a store write touched no agent-status, tab, orchestration, sender, or dashboard-owner input. */
export function isAgentStatusProjectionNoop(
  data: AgentStatusProjectionState,
  state: AppState,
  changes: readonly AgentStatusChange[],
  refreshKeys: readonly string[],
  fullResync: boolean
): boolean {
  const previous = data.inputs
  if (
    !previous ||
    changes.length > 0 ||
    refreshKeys.length > 0 ||
    fullResync ||
    data.touchedWorktrees.size > 0
  ) {
    return false
  }
  const relayedHosts =
    (state.settings?.hiddenExecutionHostIds?.length ?? 0) > 0
      ? relayedWslHostsSnapshot()
      : undefined
  if (
    state.tabsByWorktree !== previous.tabsByWorktree ||
    hasUnifiedAgentSessionTabChange(previous.unifiedTabsByWorktree, state.unifiedTabsByWorktree) ||
    state.runtimePaneTitlesByTabId !== previous.runtimePaneTitlesByTabId ||
    state.ptyIdsByTabId !== previous.ptyIdsByTabId ||
    state.terminalLayoutsByTabId !== previous.terminalLayoutsByTabId ||
    state.paneForegroundAgentByPaneKey !== previous.paneForegroundAgentByPaneKey ||
    state.runtimeAgentOrchestrationByPaneKey !== previous.runtimeAgentOrchestrationByPaneKey ||
    state.migrationUnsupportedByPtyId !== previous.migrationUnsupportedByPtyId ||
    state.agentSenderPublicationsByHost !== previous.agentSenderPublicationsByHost ||
    state.acknowledgedAgentsByPaneKey !== previous.acknowledgedAgentsByPaneKey ||
    state.repos !== previous.repos ||
    selectWorktreesByRepo(state) !== selectWorktreesByRepo(previous) ||
    selectFolderWorkspaces(state) !== selectFolderWorkspaces(previous) ||
    state.projectGroups !== previous.projectGroups ||
    state.settings !== previous.settings ||
    state.runtimeEnvironments !== previous.runtimeEnvironments ||
    data.relayedWslHosts !== relayedHosts
  ) {
    return false
  }
  if (state.agentStatusByPaneKey.replacementCount > 0) {
    for (const key of state.agentStatusByPaneKey.stagedKeys()) {
      if (state.agentStatusByPaneKey.wasMoved(key)) {
        return false
      }
    }
  }
  if (remoteRowContextsFor(state) !== data.remoteRows) {
    return false
  }
  return sameStructuredAgentSessionOwnerInputs(state, previous)
}

const EMPTY_MOVED_SENDERS: readonly string[] = []

export function detectProjectionSenderChanges(
  data: AgentStatusProjectionState,
  previous: AgentStatusProjectionInputs | null,
  state: AppState,
  changes: readonly AgentStatusChange[]
): { senderLocationsChanged: boolean; movedSenders: readonly string[] } {
  const sendersChanged =
    previous?.agentSenderPublicationsByHost !== state.agentSenderPublicationsByHost
  const senderLocationsChanged =
    !previous ||
    (sendersChanged && !samePublishingHosts(previous, state)) ||
    previous.tabsByWorktree !== state.tabsByWorktree ||
    hasUnifiedAgentSessionTabChange(previous.unifiedTabsByWorktree, state.unifiedTabsByWorktree) ||
    !sameStructuredAgentSessionOwnerInputs(state, previous) ||
    changes.some(
      (change) =>
        change.previous?.terminalHandle !== change.current?.terminalHandle ||
        (Boolean(change.previous?.terminalHandle || change.current?.terminalHandle) &&
          change.previous?.worktreeId !== change.current?.worktreeId)
    )
  // Only a publication moved: notify the senders whose answer it moved, not every card.
  const movedSenders =
    previous && sendersChanged && !senderLocationsChanged
      ? movedAgentSenderChannels(previous, state, data.listeners.keys())
      : EMPTY_MOVED_SENDERS
  return { senderLocationsChanged, movedSenders }
}
