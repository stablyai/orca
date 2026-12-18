import type { RuntimeMobileSessionSnapshotTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'

export function forgetStoppedPaneBinding(
  rows: RuntimeMobileSessionSnapshotTab[],
  tabId: string,
  leafId: string,
  ptyId: string
): RuntimeMobileSessionSnapshotTab[] | undefined {
  let changed = false
  const tabs = rows.map((tab) => {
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
  return changed ? tabs : undefined
}
