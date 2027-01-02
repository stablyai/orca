import type { FocusTerminalPaneDetail } from '@/constants/terminal'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { resolveLeafIdForManager } from '@/lib/pane-manager/pane-key-resolution'
import { useAppStore } from '@/store/index'
import { flashFocusedPaneRim } from '@/lib/pane-manager/pane-focus/focused-pane-rim-flash'

type FocusTerminalPaneManager = {
  getNumericIdForLeaf(leafId: string): number | null
  getPanes(): Pick<ManagedPane, 'id' | 'leafId' | 'container'>[]
  setActivePane(paneId: number, opts?: { focus?: boolean }): void
}

type FocusTerminalPaneEventDeps = {
  tabId: string
  manager: FocusTerminalPaneManager | null
  acknowledgeAgents: (paneKeys: string[]) => void
  surfaceStaleAgentRow: (tabId: string, leafId: string) => void
  scrollToBottomIfOutputSinceLastView?: (paneId: number) => void
  /** The pane this window has expanded; a paired host's saved layout can name another. */
  expandedPaneIdRef: React.RefObject<number | null>
  toggleExpandPane: (paneId: number) => void
  persistLayoutSnapshot: () => void
}

export function handleFocusTerminalPaneDetail(
  detail: FocusTerminalPaneDetail | undefined,
  {
    tabId,
    manager,
    acknowledgeAgents,
    surfaceStaleAgentRow,
    scrollToBottomIfOutputSinceLastView,
    expandedPaneIdRef,
    toggleExpandPane,
    persistLayoutSnapshot
  }: FocusTerminalPaneEventDeps
): void {
  if (!detail?.tabId || detail.tabId !== tabId) {
    return
  }
  if (!manager || !detail.leafId) {
    return
  }
  const resolution = resolveLeafIdForManager(
    tabId,
    detail.leafId,
    manager,
    detail.ackPaneKeyOnSuccess ?? null
  )
  if (resolution.status !== 'resolved') {
    // Why: stale pane keys must fail closed instead of focusing a sibling pane.
    if (resolution.leafId) {
      surfaceStaleAgentRow(tabId, resolution.leafId)
    }
    return
  }
  const expandedPaneId = expandedPaneIdRef.current
  const otherExpanded = expandedPaneId !== null && expandedPaneId !== resolution.numericPaneId
  if (detail.expandPane) {
    if (expandedPaneId !== resolution.numericPaneId) {
      toggleExpandPane(resolution.numericPaneId)
    }
  } else if (otherExpanded && detail.collapseExpandedPane) {
    toggleExpandPane(expandedPaneId)
  }
  manager.setActivePane(resolution.numericPaneId, { focus: true })
  if (detail.collapseExpandedPane) {
    const savedExpandedLeafId = useAppStore.getState().terminalLayoutsByTabId[tabId]?.expandedLeafId
    if (savedExpandedLeafId && savedExpandedLeafId !== detail.leafId) {
      // A paired host expanded this pane; it is not expanded in this window.
      persistLayoutSnapshot()
    }
  }
  if (detail.scrollToBottomIfOutputSinceLastView) {
    scrollToBottomIfOutputSinceLastView?.(resolution.numericPaneId)
  }
  if (detail.flashFocusedPane) {
    const pane = manager.getPanes().find((candidate) => candidate.id === resolution.numericPaneId)
    if (pane) {
      flashFocusedPaneRim(
        pane.container,
        detail.flashFocusedPane === 'preview' ? 'preview' : 'default'
      )
    }
  }
  if (detail.ackPaneKeyOnSuccess) {
    acknowledgeAgents([detail.ackPaneKeyOnSuccess])
  }
}
