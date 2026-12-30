import { placeCreatedSessionTab } from '../../../../src/shared/workspace-layout/tab-groups/session-tab-placement'
import type { MobileSessionTab } from './mobile-session-tabs'
import {
  LAUNCHED_SELECTION_SNAPSHOT_BUDGET,
  type CreatedTerminalTab,
  type PendingSessionSelection
} from './pending-session-selection'

export function armCreatedSelection(
  scope: {
    pendingSelectionRef: { current: PendingSessionSelection | null }
    sessionTabsRef: { readonly current: readonly MobileSessionTab[] }
  },
  created: CreatedTerminalTab,
  afterTabId: string | undefined
): void {
  // Once the host has listed the tab, its absence means it closed.
  const unlisted = scope.sessionTabsRef.current.some((tab) => tab.id === created.id)
    ? {}
    : {
        unlisted: {
          tab: { ...created, isActive: false },
          afterTabId,
          snapshotsLeft: LAUNCHED_SELECTION_SNAPSHOT_BUDGET
        }
      }
  scope.pendingSelectionRef.current =
    typeof created.terminal === 'string'
      ? { kind: 'terminal', handle: created.terminal, tabId: created.id, ...unlisted }
      : { kind: 'tab', tabId: created.id, ...unlisted }
}

export function unlistedCreatedTab(
  selection: PendingSessionSelection | null
): CreatedTerminalTab | null {
  return selection && 'unlisted' in selection ? (selection.unlisted?.tab ?? null) : null
}

/** The strip without the tab the phone is holding for the host to list. */
export function hostListedTabs(
  tabs: readonly MobileSessionTab[],
  selection: PendingSessionSelection | null
): readonly MobileSessionTab[] {
  const created = unlistedCreatedTab(selection)
  return created ? tabs.filter((tab) => tab.id !== created.id) : tabs
}

/** An exited terminal will never be listed. An error can be transient, so only an end releases it. */
export function releaseCreatedTabOnExit(
  scope: {
    pendingSelectionRef: { current: PendingSessionSelection | null }
    selectedSessionTabIdRef: { current: string | null }
  },
  handle: string,
  streamEvent: 'end' | 'error'
): void {
  const selection = scope.pendingSelectionRef.current
  if (
    streamEvent !== 'end' ||
    selection?.kind !== 'terminal' ||
    selection.handle !== handle ||
    !selection.unlisted
  ) {
    return
  }
  const { unlisted, ...listed } = selection
  scope.pendingSelectionRef.current = listed
  if (scope.selectedSessionTabIdRef.current === unlisted.tab.id) {
    scope.selectedSessionTabIdRef.current = null
  }
}

/** Keeps a created tab in the strip until the host lists it or the snapshot budget runs out. */
export function keepUnlistedCreatedTab(
  selection: PendingSessionSelection | null,
  tabs: MobileSessionTab[]
): { selection: PendingSessionSelection | null; tabs: MobileSessionTab[] } {
  if (!selection || !('unlisted' in selection) || !selection.unlisted) {
    return { selection, tabs }
  }
  const { unlisted, ...listed } = selection
  if (
    tabs.some(
      (tab) =>
        tab.id === unlisted.tab.id ||
        (selection.kind === 'terminal' &&
          tab.type === 'terminal' &&
          tab.terminal === selection.handle)
    )
  ) {
    return { selection: listed, tabs }
  }
  const snapshotsLeft = unlisted.snapshotsLeft - 1
  if (snapshotsLeft === 0) {
    // The host's terminal inventory decides how long a handle stays selected.
    return { selection: selection.kind === 'terminal' ? listed : null, tabs }
  }
  return {
    selection: { ...selection, unlisted: { ...unlisted, snapshotsLeft } },
    tabs: placeCreatedSessionTab(tabs, unlisted.tab, unlisted.afterTabId, {
      afterParentGroup: true
    })
  }
}
