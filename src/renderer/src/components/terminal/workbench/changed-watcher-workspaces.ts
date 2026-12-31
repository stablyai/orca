import { useAppStore } from '@/store'
import { getTerminalTabOwnerWorktreeId } from '@/store/terminals/ownership/terminal-tab-owner-index'
import type { TerminalWatcherInputSnapshot } from './terminal-watcher-input-snapshot'

function idsInOnlyOne(before: ReadonlySet<string>, after: ReadonlySet<string>): string[] {
  return [
    ...[...before].filter((id) => !after.has(id)),
    ...[...after].filter((id) => !before.has(id))
  ]
}

/** Adds the workspaces these input changes affect. The caller adds new and invalidated ones. */
export function addWorkspacesWithChangedWatcherInputs(
  dirty: Set<string>,
  previous: TerminalWatcherInputSnapshot,
  current: TerminalWatcherInputSnapshot,
  mountedWorktreeIds: ReadonlySet<string>
): void {
  if (
    (previous.activeTabId !== current.activeTabId ||
      previous.backgroundMountRevision !== current.backgroundMountRevision) &&
    current.renderedActiveWorktreeId
  ) {
    dirty.add(current.renderedActiveWorktreeId)
  }
  if (
    previous.activeView !== current.activeView ||
    previous.renderedActiveWorktreeId !== current.renderedActiveWorktreeId
  ) {
    for (const id of [previous.renderedActiveWorktreeId, current.renderedActiveWorktreeId]) {
      if (id) {
        dirty.add(id)
      }
    }
  }
  if (previous.startupTerminalTabHold !== current.startupTerminalTabHold) {
    for (const hold of [previous.startupTerminalTabHold, current.startupTerminalTabHold]) {
      if (hold) {
        dirty.add(hold.worktreeId)
      }
    }
  }
  if (previous.activityTerminalPortals !== current.activityTerminalPortals) {
    for (const portal of [
      ...previous.activityTerminalPortals,
      ...current.activityTerminalPortals
    ]) {
      dirty.add(portal.worktreeId)
    }
  }
  if (previous.effectiveParkedTerminalWorktreeIds !== current.effectiveParkedTerminalWorktreeIds) {
    for (const id of idsInOnlyOne(
      previous.effectiveParkedTerminalWorktreeIds,
      current.effectiveParkedTerminalWorktreeIds
    )) {
      dirty.add(id)
    }
  }
  if (previous.evictionExemptTerminalTabIds !== current.evictionExemptTerminalTabIds) {
    const { tabsByWorktree } = useAppStore.getState()
    for (const tabId of idsInOnlyOne(
      previous.evictionExemptTerminalTabIds,
      current.evictionExemptTerminalTabIds
    )) {
      const id = getTerminalTabOwnerWorktreeId(tabsByWorktree, tabId)
      if (id) {
        dirty.add(id)
      }
    }
  }
  if (previous.anyMountedWorktreeHasLayout !== current.anyMountedWorktreeHasLayout) {
    for (const id of mountedWorktreeIds) {
      dirty.add(id)
    }
  }
}
