import { useEffect } from 'react'
import {
  isHostAuthoritativeLayout,
  planTerminalLiveLayoutInsertions,
  planTerminalLiveLayoutRemovals,
  selectRetiredPaneIds,
  trackRetiredLeafIds
} from './terminal-live-layout-reconciliation'
import { collectLeafIds } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import type { TerminalPaneGroups } from '../../controller/terminal-pane-groups'
import { useAppStore } from '@/store/index'
import { notePaneStartedOnServer } from '@/runtime/hosted-terminals/creation/pane-started-on-server'
import { isFocusInsideOrUnclaimed } from '@/lib/pane-manager/pane-focus/pane-overlay-focus'
import { frameDrawnServerEnvironmentId } from '@/runtime/workspace-layout/frames/paired-server-workspace'
import {
  takeOwnSplitPane,
  takePaneMountFocused
} from '@/runtime/workspace-layout/intents/layout-owner-pane-intents'
import { withoutLayoutPersist } from '../persistence/without-layout-persist'

export function useHostTerminalLayoutReconciliation({
  tabSurface,
  paneHost,
  expansion,
  paneProcess,
  savedTab,
  persistence,
  expandActions,
  closeActions,
  mount,
  hostLayoutLeafIdsRef
}: Pick<
  TerminalPaneGroups,
  | 'tabSurface'
  | 'paneHost'
  | 'expansion'
  | 'paneProcess'
  | 'savedTab'
  | 'persistence'
  | 'expandActions'
  | 'closeActions'
  | 'mount'
> & { hostLayoutLeafIdsRef: React.RefObject<ReadonlySet<string>> }): void {
  const { isActive, tabId, worktreeId } = tabSurface
  const { managerRef, paneCount, paneTransportsRef } = paneHost
  const { expandedPaneIdRef } = expansion
  const { ptyRecoveryStatesByPaneId } = paneProcess
  const { restoredLayout } = savedTab
  const { hostRetiredLeafIdsRef, persistLayoutSnapshot, suppressLayoutPersistRef } = persistence
  const { toggleExpandPane } = expandActions
  const { executeClosePane } = closeActions
  const { terminalManager } = mount
  useEffect(() => {
    const manager = managerRef.current
    if (!terminalManager || manager !== terminalManager || !restoredLayout.root) {
      return
    }
    // Why the retired check: dropping a retired leaf can drop the layout's only remote PTY id.
    if (
      hostRetiredLeafIdsRef.current.size === 0 &&
      !isHostAuthoritativeLayout({
        isWebClient: !!(globalThis as { __ORCA_WEB_CLIENT__?: boolean }).__ORCA_WEB_CLIENT__,
        ptyIdsByLeafId: restoredLayout.ptyIdsByLeafId
      })
    ) {
      return
    }
    const layoutLeafIds = new Set(collectLeafIds(restoredLayout.root))
    const mountedLeafIds = manager.getPanes().map((pane) => pane.leafId)
    const retiredLeafIds = trackRetiredLeafIds({
      retiredLeafIds: hostRetiredLeafIdsRef.current,
      previousLayoutLeafIds: hostLayoutLeafIdsRef.current,
      layoutLeafIds,
      mountedLeafIds
    })
    hostLayoutLeafIdsRef.current = layoutLeafIds
    hostRetiredLeafIdsRef.current = retiredLeafIds
    const insertions = planTerminalLiveLayoutInsertions(restoredLayout.root, mountedLeafIds)
    const removals = planTerminalLiveLayoutRemovals(
      restoredLayout.root,
      mountedLeafIds,
      retiredLeafIds
    )
    if (insertions.length === 0 && removals.length === 0) {
      return
    }
    let requestedPaneId: number | null = null
    let ownSplitPaneId: number | null = null
    let ownSplitExpectedLeafIds: readonly string[] = []
    const insertPanes = (): boolean => {
      let appliedInsertion = false
      for (const insertion of insertions) {
        const ptyId = restoredLayout.ptyIdsByLeafId?.[insertion.newLeafId]
        const sourcePaneId = manager.getNumericIdForLeaf(insertion.sourceLeafId)
        if (!ptyId || sourcePaneId === null || manager.getNumericIdForLeaf(insertion.newLeafId)) {
          continue
        }
        const splitRatio =
          insertion.ratio === undefined
            ? undefined
            : insertion.placement === 'before'
              ? 1 - insertion.ratio
              : insertion.ratio
        const createdPane = manager.splitPaneAroundLeafIds(
          insertion.sourceLeafIds,
          sourcePaneId,
          insertion.direction,
          {
            ...(splitRatio !== undefined && { ratio: splitRatio }),
            leafId: insertion.newLeafId,
            ptyId,
            placement: insertion.placement
          }
        )
        if (createdPane) {
          appliedInsertion = true
          if (takePaneMountFocused(tabId, insertion.newLeafId)) {
            requestedPaneId = createdPane.id
            continue
          }
          const expectedActiveLeafIds = takeOwnSplitPane(tabId, insertion)
          if (expectedActiveLeafIds) {
            notePaneStartedOnServer(insertion.newLeafId)
            ownSplitPaneId = createdPane.id
            ownSplitExpectedLeafIds = expectedActiveLeafIds
          }
        }
      }
      return appliedInsertion
    }
    const framesDraw = frameDrawnServerEnvironmentId(useAppStore.getState(), worktreeId) !== null
    // The frame that adds a pane may also resize the others, so its sizes are applied before the save.
    const appliedInsertion = framesDraw
      ? withoutLayoutPersist(suppressLayoutPersistRef, insertPanes)
      : insertPanes()
    // Close host-retired panes only after their PTYs clear; recovery-state changes retry pending exits, preventing blank ghosts without killing live terminals.
    const retiredPaneIds = selectRetiredPaneIds(removals, {
      paneCount: manager.getPanes().length,
      paneIdForLeaf: (leafId) => manager.getNumericIdForLeaf(leafId),
      ptyIdForPane: (paneId) => paneTransportsRef.current.get(paneId)?.getPtyId()
    })
    for (const paneId of retiredPaneIds) {
      // Host-retired PTY-less panes: housekeeping, never a user close of the tab.
      executeClosePane(paneId, 'cleanup')
    }
    if (appliedInsertion) {
      if (framesDraw) {
        manager.applyLayoutGeometry(restoredLayout.root, true)
      }
      persistLayoutSnapshot()
    }
    // Why re-activate: a later pane of the same frame may have taken the activation from the user's own
    // split; the frame's active leaf is the pre-split one. A frame whose active leaf is another pane means
    // the user moved there before the frame arrived: keep it, as in a frame without an own split.
    const ownSplitActivePaneId =
      ownSplitPaneId !== null && ownSplitExpectedLeafIds.includes(restoredLayout.activeLeafId ?? '')
        ? ownSplitPaneId
        : null
    const activePaneId = restoredLayout.activeLeafId
      ? manager.getNumericIdForLeaf(restoredLayout.activeLeafId)
      : null
    const fallbackActivePaneId = manager.getActivePane()?.id ?? manager.getPanes()[0]?.id ?? null
    // The server frame can still carry this client's selection from before its drop or split.
    const nextActivePaneId =
      requestedPaneId ?? ownSplitActivePaneId ?? activePaneId ?? fallbackActivePaneId
    if (nextActivePaneId !== null) {
      // An expanded sibling would keep the activated pane hidden; setActivePane alone decides focus.
      const expandedPaneId = expandedPaneIdRef.current
      if (expandedPaneId !== null && expandedPaneId !== nextActivePaneId) {
        toggleExpandPane(expandedPaneId, { focus: false })
      }
      const takesKeyboard =
        requestedPaneId !== null ||
        ownSplitActivePaneId !== null ||
        manager.getPanes().some((pane) => isFocusInsideOrUnclaimed(pane.container))
      manager.setActivePane(nextActivePaneId, { focus: isActive && takesKeyboard })
    }
    // Why ptyRecoveryStatesByPaneId: a host-retired pane whose PTY has not yet
    // finished ending is kept until this re-run, when its transport reports a new
    // recovery state and its PTY has cleared.
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- hostLayoutLeafIdsRef keeps the same mount-owned identity.
  }, [
    executeClosePane,
    expandedPaneIdRef,
    isActive,
    paneCount,
    persistLayoutSnapshot,
    ptyRecoveryStatesByPaneId,
    restoredLayout,
    hostRetiredLeafIdsRef,
    managerRef,
    terminalManager,
    paneTransportsRef,
    suppressLayoutPersistRef,
    tabId,
    toggleExpandPane,
    worktreeId
  ])
}
