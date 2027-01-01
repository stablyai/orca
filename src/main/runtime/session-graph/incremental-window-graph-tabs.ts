// Touched-tab steps of the incremental window-graph install.

import type { RuntimeSyncedTab } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { ComposedGraphDelta } from '../terminal/surface/incremental-main-surface-composer'

type TabsById = ReadonlyMap<string, Readonly<RuntimeSyncedTab>>

/** The touched tabs as they stood before the patch; undefined for a tab the graph adds. */
export function snapshotTouchedTabs(
  graphDelta: ComposedGraphDelta,
  getTabs: () => TabsById
): Map<string, Readonly<RuntimeSyncedTab> | undefined> {
  const previousTouchedTabs = new Map<string, Readonly<RuntimeSyncedTab> | undefined>()
  const tabsBefore = getTabs()
  for (const tabId of graphDelta.removedTabIds) {
    previousTouchedTabs.set(tabId, tabsBefore.get(tabId))
  }
  for (const tab of graphDelta.upsertTabs) {
    if (!previousTouchedTabs.has(tab.tabId)) {
      previousTouchedTabs.set(tab.tabId, tabsBefore.get(tab.tabId))
    }
  }
  return previousTouchedTabs
}

/** Adds the workspaces whose tabs look different now; true when a tab came, went or changed workspace. */
export function collectTouchedTabChanges(
  graphDelta: ComposedGraphDelta,
  previousTouchedTabs: ReadonlyMap<string, Readonly<RuntimeSyncedTab> | undefined>,
  tabsAfter: TabsById,
  visibleChangedWorktrees: Set<string>
): boolean {
  let anyTabMovedOrRemoved = false
  for (const tabId of graphDelta.removedTabIds) {
    const prev = previousTouchedTabs.get(tabId)
    if (prev) {
      visibleChangedWorktrees.add(prev.worktreeId)
      anyTabMovedOrRemoved = true
    }
  }
  for (const tab of graphDelta.upsertTabs) {
    const prev = previousTouchedTabs.get(tab.tabId)
    const current = tabsAfter.get(tab.tabId)
    if (!prev && current) {
      visibleChangedWorktrees.add(current.worktreeId)
      anyTabMovedOrRemoved = true
    } else if (prev && current && prev !== current) {
      if (prev.title !== current.title) {
        visibleChangedWorktrees.add(current.worktreeId)
      }
      if (prev.worktreeId !== current.worktreeId) {
        anyTabMovedOrRemoved = true
      }
    }
  }
  return anyTabMovedOrRemoved
}
