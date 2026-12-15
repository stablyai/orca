import { isPersonWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'

export type SnapshotCapabilityTab = { id: string; ptyId?: string | null }
export type SnapshotCapabilityBindingState = {
  tabsByWorktree: Readonly<Record<string, readonly SnapshotCapabilityTab[]>>
  ptyIdsByTabId: Readonly<Record<string, readonly string[]>>
  pendingReconnectPtyIdByTabId?: Readonly<Record<string, string>>
  terminalLayoutsByTabId?: Readonly<
    Record<string, { ptyIdsByLeafId?: Readonly<Record<string, string>> }>
  >
}

export function collectTerminalProviderSnapshotPtyIds(
  state: SnapshotCapabilityBindingState
): string[] {
  const ids = new Set<string>()
  // A viewed teammate's terminals are theirs: this window holds none of them.
  const viewedTabIds = new Set<string>()
  for (const [worktreeId, worktreeTabs] of Object.entries(state.tabsByWorktree)) {
    if (isPersonWorkspaceKey(worktreeId)) {
      for (const tab of worktreeTabs) {
        viewedTabIds.add(tab.id)
      }
      continue
    }
    for (const tab of worktreeTabs) {
      if (tab.ptyId) {
        ids.add(tab.ptyId)
      }
      for (const ptyId of state.ptyIdsByTabId[tab.id] ?? []) {
        ids.add(ptyId)
      }
    }
  }
  for (const [tabId, ptyId] of Object.entries(state.pendingReconnectPtyIdByTabId ?? {})) {
    if (!viewedTabIds.has(tabId)) {
      ids.add(ptyId)
    }
  }
  for (const [tabId, layout] of Object.entries(state.terminalLayoutsByTabId ?? {})) {
    if (viewedTabIds.has(tabId)) {
      continue
    }
    for (const ptyId of Object.values(layout.ptyIdsByLeafId ?? {})) {
      ids.add(ptyId)
    }
  }
  return [...ids]
}
