import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

/** The terminal service refuses to reattach a terminal it was told to kill, so the pane's row
 *  stops naming it, as the saved layout already does. Null when no row names it. */
export function withoutStoppedTerminal(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  tabId: string,
  leafId: string,
  ptyId: string
): RuntimeMobileSessionTabsSnapshot | null {
  let changed = false
  const tabs = snapshot.tabs.map((tab) => {
    if (tab.type !== 'terminal' || tab.parentTabId !== tabId) {
      return tab
    }
    const own = tab.leafId === leafId && tab.ptyId === ptyId
    const layout = tab.parentLayout
    const inLayout = layout?.ptyIdsByLeafId?.[leafId] === ptyId
    if (!own && !inLayout) {
      return tab
    }
    changed = true
    const { [leafId]: _stopped, ...ptyIdsByLeafId } = layout?.ptyIdsByLeafId ?? {}
    return {
      ...tab,
      ...(own ? { ptyId: null, incarnationId: null } : {}),
      ...(layout && inLayout ? { parentLayout: { ...layout, ptyIdsByLeafId } } : {})
    }
  })
  return changed ? { ...snapshot, tabs } : null
}
