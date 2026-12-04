import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useAppStore } from '@/store/index'
import { pairedServerMirrors } from '@/runtime/workspace-layout/frames/paired-server-workspace'
import { registerMountedPaneTreeReconciler } from '@/runtime/workspace-layout/frames/mounted-pane-tree-reconcilers'
import {
  isTabPaneTreeHeld,
  onTabPaneTreeRedraw,
  requestTabPaneTreeRedraw
} from '@/runtime/workspace-layout/intents/layout-owner-pane-tree-holds'
import type { TerminalLayoutSnapshot } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { isHostAuthoritativeLayout } from '../reconciliation/terminal-live-layout-reconciliation'
import { reconcileMountedPanesToLayout } from '../reconciliation/terminal-pane-frame-reconciliation'
import type { TerminalPaneMountedController } from '../../mounting/use-terminal-pane-lifecycle-stage'

type ReconciledLayoutRecord = {
  manager: NonNullable<TerminalPaneMountedController['terminalManager']>
  layout: TerminalLayoutSnapshot
  persistedLayout: TerminalLayoutSnapshot | undefined
  zoomed: boolean
  redraws: number
}

/** Local tabs follow main’s framed tree; paired tabs use host reconciliation, and pending local commands hold their tab until answered. */
export function useLayoutOwnerPaneTree(controller: TerminalPaneMountedController): void {
  const {
    closePaneLocally,
    expandedPaneIdRef,
    isolatedPaneKey,
    managerRef,
    paneTransportsRef,
    terminalManager,
    persistLayoutSnapshot,
    restoredLayout,
    tabId,
    worktreeId
  } = controller
  const [redraws, setRedraws] = useState(0)
  useEffect(
    () =>
      onTabPaneTreeRedraw((redrawnTabId) => {
        if (redrawnTabId === tabId) {
          setRedraws((count) => count + 1)
        }
      }),
    [tabId]
  )
  const zoomed = restoredLayout.expandedLeafId != null || isolatedPaneKey !== null
  const wasZoomed = useRef(zoomed)
  useEffect(() => {
    // Collapsing writes the window's pre-zoom tree to the store; main's comes back from frames.
    if (wasZoomed.current && !zoomed) {
      requestTabPaneTreeRedraw(tabId)
    }
    wasZoomed.current = zoomed
  }, [zoomed, tabId])

  const lastReconciledRef = useRef<ReconciledLayoutRecord | null>(null)
  const latestRef = useRef({
    closePaneLocally,
    isolatedPaneKey,
    persistLayoutSnapshot,
    redraws,
    terminalManager,
    worktreeId
  })
  latestRef.current = {
    closePaneLocally,
    isolatedPaneKey,
    persistLayoutSnapshot,
    redraws,
    terminalManager,
    worktreeId
  }

  const reconcileLayout = useCallback(
    (layout: TerminalLayoutSnapshot, isZoomed: boolean, redrawCount: number): void => {
      const latest = latestRef.current
      const manager = managerRef.current
      if (
        !latest.terminalManager ||
        manager !== latest.terminalManager ||
        isTabPaneTreeHeld(tabId) ||
        // By host kind, as frames decide it: a paired-server tab may not have bound a remote PTY yet.
        pairedServerMirrors(useAppStore.getState())(latest.worktreeId) ||
        isHostAuthoritativeLayout({
          isWebClient: isWebClientLocation(),
          ptyIdsByLeafId: layout.ptyIdsByLeafId
        })
      ) {
        return
      }
      const previous = lastReconciledRef.current
      if (
        previous &&
        previous.manager === manager &&
        previous.zoomed === isZoomed &&
        previous.redraws === redrawCount &&
        (previous.layout === layout || previous.persistedLayout === layout)
      ) {
        return
      }
      const changed = reconcileMountedPanesToLayout({
        tabId,
        manager,
        layout,
        closePane: (paneId, leafId, kind) => {
          if (kind === 'user') {
            latest.closePaneLocally(paneId, leafId, 'user')
          } else {
            // An exited pane closes as the window's exit path closes it: no user-close clean-up.
            manager.closePane(paneId)
          }
        },
        isExpanded: expandedPaneIdRef.current !== null || isZoomed,
        isAttached: (paneId) => Boolean(paneTransportsRef.current.get(paneId)?.getPtyId())
      })
      if (changed) {
        latest.persistLayoutSnapshot()
      }
      lastReconciledRef.current = {
        manager,
        layout,
        persistedLayout: useAppStore.getState().terminalLayoutsByTabId[tabId],
        zoomed: isZoomed,
        redraws: redrawCount
      }
    },
    [expandedPaneIdRef, managerRef, paneTransportsRef, tabId]
  )

  useLayoutEffect(
    () =>
      registerMountedPaneTreeReconciler(tabId, () => {
        const layout = useAppStore.getState().terminalLayoutsByTabId[tabId]
        if (!layout) {
          return
        }
        const latest = latestRef.current
        const nextZoomed = layout.expandedLeafId != null || latest.isolatedPaneKey !== null
        reconcileLayout(layout, nextZoomed, latest.redraws)
      }),
    [reconcileLayout, tabId]
  )

  // Before paint: a pane main's frame adds is drawn in the frame that brought it, not one later.
  useLayoutEffect(() => {
    reconcileLayout(restoredLayout, zoomed, redraws)
  }, [restoredLayout, redraws, zoomed, worktreeId, terminalManager, reconcileLayout])
}
