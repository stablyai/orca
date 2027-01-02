import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  resolveWebSessionVisibleTabId,
  type peekWebSessionFocusIntent
} from '../navigation/web-session-focus-intent'
import type { WebSessionTabsSyncState } from '../state'

type FocusIntent = ReturnType<typeof peekWebSessionFocusIntent>
type HostTab = RuntimeMobileSessionTabsResult['tabs'][number]

function findFocusIntentTab(
  snapshot: RuntimeMobileSessionTabsResult,
  focusIntent: FocusIntent
): HostTab | null {
  if (!focusIntent) {
    return null
  }
  const { hostTabId, leafId } = focusIntent
  if (leafId) {
    return (
      snapshot.tabs.find(
        (tab) =>
          tab.type === 'terminal' &&
          tab.leafId === leafId &&
          (tab.id === hostTabId || tab.parentTabId === hostTabId)
      ) ?? null
    )
  }
  return (
    snapshot.tabs.find(
      (tab) =>
        tab.id === hostTabId ||
        (tab.type === 'terminal' && tab.parentTabId === hostTabId) ||
        (tab.type === 'browser' && tab.browserPageId === hostTabId)
    ) ?? null
  )
}

/** Whether the user still looks at the tab and pane they were in when they asked for the new tab. */
function viewerStayedInPlace(
  state: WebSessionTabsSyncState,
  worktreeId: string,
  focusIntent: FocusIntent
): boolean {
  const expectedTabId = focusIntent?.expectedCurrentLocalTabId
  const visibleTabId = resolveWebSessionVisibleTabId(state, worktreeId)
  const expectedLeafId = focusIntent?.expectedCurrentLocalLeafId
  const visibleLeafId = visibleTabId
    ? (state.terminalLayoutsByTabId[visibleTabId]?.activeLeafId ?? null)
    : null
  return (
    (expectedTabId === undefined || expectedTabId === visibleTabId) &&
    (expectedLeafId === undefined ||
      visibleLeafId === expectedLeafId ||
      visibleLeafId === focusIntent?.leafId)
  )
}

/** The tab this frame may bring to the front: the one the user asked for, else the one a "follow" host shows. */
export function resolveNavigationIntentTab(
  state: WebSessionTabsSyncState,
  snapshot: RuntimeMobileSessionTabsResult,
  worktreeId: string,
  focusIntent: FocusIntent
) {
  const matchingFocusIntentTab = findFocusIntentTab(snapshot, focusIntent)
  const stayedInPlace = viewerStayedInPlace(state, worktreeId, focusIntent)
  const callerFocusIntentTab = stayedInPlace ? matchingFocusIntentTab : null
  const followIntentTab =
    snapshot.navigationIntent === 'follow'
      ? (snapshot.tabs.find((tab) => tab.id === snapshot.activeTabId) ?? null)
      : null
  return {
    matchingFocusIntentTab,
    callerFocusIntentTab,
    navigationIntentTab: callerFocusIntentTab ?? followIntentTab
  }
}
