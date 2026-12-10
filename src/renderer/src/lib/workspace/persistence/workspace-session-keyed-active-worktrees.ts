import { ownWorkspaceEntries, ownWorkspaceKeys } from '../ownership/own-workspace-entries'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isWorkspaceSessionRecord } from '../../../../../shared/workspace-session/workspace-session-host-records'
import type { AcknowledgedWorkspaceSessionEntries } from './workspace-session-acknowledged-entries'
import { TERMINAL_TITLE_SCOPE } from './workspace-session-title-partitions'
import {
  hasReconnectableSession,
  sessionTabIds,
  type TerminalPresenceSnapshot
} from './workspace-session-keyed-ssh-presence'

export function orderActiveWorktrees(
  tabsByWorktree: TerminalPresenceSnapshot['tabsByWorktree'],
  activeSet: ReadonlySet<string>
): string[] {
  const ordered: string[] = []
  for (const worktreeId of ownWorkspaceKeys(tabsByWorktree)) {
    if (activeSet.has(worktreeId)) {
      ordered.push(worktreeId)
    }
  }
  return ordered
}

/** Each host's full active-worktree list as the whole split routes it; null when one is contested. */
export function activeWorktreesByHost(
  state: TerminalPresenceSnapshot,
  hostIdByWorktreeId: (worktreeId: string) => ExecutionHostId,
  isContested: (field: string, worktreeId: string, entryKey?: string) => boolean
): Map<ExecutionHostId, string[]> | null {
  const byHost = new Map<ExecutionHostId, string[]>()
  // A teammate's viewed workspaces route to their own (unwritten) partitions in the whole split too.
  for (const [worktreeId, tabs] of ownWorkspaceEntries(state.tabsByWorktree)) {
    if (!tabs.some((tab) => hasReconnectableSession(state, tab))) {
      continue
    }
    if (isContested('activeWorktreeIdsOnShutdown', worktreeId)) {
      return null
    }
    const hostId = hostIdByWorktreeId(worktreeId)
    let list = byHost.get(hostId)
    if (!list) {
      list = []
      byHost.set(hostId, list)
    }
    list.push(worktreeId)
  }
  return byHost
}

export function hasLingeringRemovedTabBuffers(
  state: TerminalPresenceSnapshot,
  acknowledged: AcknowledgedWorkspaceSessionEntries,
  worktreesByHost: ReadonlyMap<ExecutionHostId, ReadonlySet<string>>,
  tabsWorktrees: ReadonlySet<string>
): boolean {
  const localOnly = state.localOnlyScrollbackByTabId
  for (const [hostId, wts] of worktreesByHost) {
    const prevTabsField = acknowledged.acknowledgedField(hostId, TERMINAL_TITLE_SCOPE)
    if (!isWorkspaceSessionRecord(prevTabsField)) {
      continue
    }
    for (const wt of wts) {
      if (!tabsWorktrees.has(wt)) {
        continue
      }
      const prevTabIds = sessionTabIds(prevTabsField[wt])
      if (prevTabIds.length === 0) {
        continue
      }
      const currentIds = new Set((state.tabsByWorktree[wt] ?? []).map((t) => t.id))
      for (const tabId of prevTabIds) {
        if (currentIds.has(tabId)) {
          continue
        }
        const layout = state.terminalLayoutsByTabId[tabId]
        if (
          (layout && (layout.buffersByLeafId || layout.scrollbackRefsByLeafId)) ||
          (localOnly && Object.hasOwn(localOnly, tabId))
        ) {
          return true
        }
      }
    }
  }
  return false
}
