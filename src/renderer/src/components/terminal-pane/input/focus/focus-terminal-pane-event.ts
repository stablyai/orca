import type { FocusTerminalPaneDetail } from '@/constants/terminal'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { resolveLeafIdForManager } from '@/lib/pane-manager/pane-key-resolution'
import { flashFocusedPaneRim } from './focused-pane-rim-flash'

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
  /** The saved layout's expanded leaf; it is known even right after a parked pane remounts. */
  expandedLeafId?: string | null
  toggleExpandPane?: (paneId: number) => void
}

export function handleFocusTerminalPaneDetail(
  detail: FocusTerminalPaneDetail | undefined,
  {
    tabId,
    manager,
    acknowledgeAgents,
    surfaceStaleAgentRow,
    scrollToBottomIfOutputSinceLastView,
    expandedLeafId,
    toggleExpandPane
  }: FocusTerminalPaneEventDeps
): void {
  if (!detail?.tabId || detail.tabId !== tabId || detail.signal?.aborted) {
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
  const expandedPaneId =
    detail.collapseExpandedPane && expandedLeafId && expandedLeafId !== detail.leafId
      ? manager.getNumericIdForLeaf(expandedLeafId)
      : null
  if (expandedPaneId !== null) {
    // Toggling the expanded pane collapses it, as moving to another pane does.
    toggleExpandPane?.(expandedPaneId)
  }
  if (detail.signal?.aborted) {
    return
  }
  manager.setActivePane(resolution.numericPaneId, { focus: true })
  if (detail.signal?.aborted) {
    return
  }
  if (detail.scrollToBottomIfOutputSinceLastView) {
    scrollToBottomIfOutputSinceLastView?.(resolution.numericPaneId)
  }
  if (detail.flashFocusedPane && !detail.signal?.aborted) {
    const pane = manager.getPanes().find((candidate) => candidate.id === resolution.numericPaneId)
    if (pane) {
      flashFocusedPaneRim(pane.container)
    }
  }
  if (detail.ackPaneKeyOnSuccess && !detail.signal?.aborted) {
    acknowledgeAgents([detail.ackPaneKeyOnSuccess])
  }
}
