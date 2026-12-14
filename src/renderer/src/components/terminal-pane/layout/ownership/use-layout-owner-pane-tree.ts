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
import {
  hasPendingPaneStart,
  resolveTerminalLayoutActiveLeafId
} from './terminal-layout-active-leaf'
import type { TerminalPaneMountedController } from '../../mounting/use-terminal-pane-lifecycle-stage'

type ReconciledLayoutRecord = {
  manager: NonNullable<TerminalPaneMountedController['terminalManager']>
  layout: TerminalLayoutSnapshot
  persistedLayout: TerminalLayoutSnapshot | undefined
  zoomed: boolean
  redraws: number
}

function reconcileWithoutLayoutPersist(
  suppressLayoutPersistRef: TerminalPaneMountedController['suppressLayoutPersistRef'],
  args: Parameters<typeof reconcileMountedPanesToLayout>[0]
): boolean {
  // Main already saved and framed this layout: suppress PaneManager layout write-backs during reconciliation.
  const wasSuppressed = suppressLayoutPersistRef.current
  suppressLayoutPersistRef.current = true
  try {
    return reconcileMountedPanesToLayout(args)
  } finally {
    suppressLayoutPersistRef.current = wasSuppressed
  }
}

function syncReconciledActiveLeafId(
  tabId: string,
  manager: NonNullable<TerminalPaneMountedController['terminalManager']>,
  setTabLayout: TerminalPaneMountedController['setTabLayout']
): void {
  const activeLeafId = manager.getActivePane()?.leafId ?? null
  const state = useAppStore.getState()
  const currentLayout = state.terminalLayoutsByTabId[tabId]
  if (!currentLayout || !activeLeafId || activeLeafId === currentLayout.activeLeafId) {
    return
  }
  const paneStarts = state.terminalPaneStartsByPaneKey
  const resolvedActiveLeafId = resolveTerminalLayoutActiveLeafId({
    root: currentLayout.root,
    activeLeafId,
    ptyIdsByLeafId: currentLayout.ptyIdsByLeafId,
    isLeafPending: (leafId) => hasPendingPaneStart(paneStarts, tabId, leafId)
  })
  if (resolvedActiveLeafId !== currentLayout.activeLeafId) {
    setTabLayout(tabId, { ...currentLayout, activeLeafId: resolvedActiveLeafId })
  }
}

/** Local tabs follow main’s framed tree; paired tabs use host reconciliation, and pending local commands hold their tab until answered. */
export function useLayoutOwnerPaneTree(controller: TerminalPaneMountedController): void {
  const {
    closePaneLocally,
    expandedPaneIdRef,
    isolatedPaneKey,
    managerRef,
    paneTransportsRef,
    setTabLayout,
    suppressLayoutPersistRef,
    terminalManager,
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

  const reconcileLayout = useCallback(
    (layout: TerminalLayoutSnapshot, isZoomed: boolean, redrawCount: number): void => {
      const manager = managerRef.current
      if (
        !terminalManager ||
        manager !== terminalManager ||
        isTabPaneTreeHeld(tabId) ||
        // By host kind, as frames decide it: a paired-server tab may not have bound a remote PTY yet.
        pairedServerMirrors(useAppStore.getState())(worktreeId) ||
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
      const changed = reconcileWithoutLayoutPersist(suppressLayoutPersistRef, {
        tabId,
        manager,
        layout,
        closePane: (paneId, leafId, kind) => {
          if (kind === 'user') {
            closePaneLocally(paneId, leafId, 'user')
          } else {
            // An exited pane closes as the window's exit path closes it: no user-close clean-up.
            manager.closePane(paneId)
          }
        },
        isExpanded: expandedPaneIdRef.current !== null || isZoomed,
        isAttached: (paneId) => Boolean(paneTransportsRef.current.get(paneId)?.getPtyId())
      })
      if (changed) {
        syncReconciledActiveLeafId(tabId, manager, setTabLayout)
      }
      lastReconciledRef.current = {
        manager,
        layout,
        persistedLayout: useAppStore.getState().terminalLayoutsByTabId[tabId],
        zoomed: isZoomed,
        redraws: redrawCount
      }
    },
    [
      closePaneLocally,
      expandedPaneIdRef,
      managerRef,
      paneTransportsRef,
      setTabLayout,
      suppressLayoutPersistRef,
      tabId,
      terminalManager,
      worktreeId
    ]
  )

  useLayoutEffect(
    () =>
      registerMountedPaneTreeReconciler(tabId, () => {
        const layout = useAppStore.getState().terminalLayoutsByTabId[tabId]
        if (!layout) {
          return
        }
        const nextZoomed = layout.expandedLeafId != null || isolatedPaneKey !== null
        reconcileLayout(layout, nextZoomed, redraws)
      }),
    [isolatedPaneKey, reconcileLayout, redraws, tabId]
  )

  // Before paint: a pane main's frame adds is drawn in the frame that brought it, not one later.
  useLayoutEffect(() => {
    reconcileLayout(restoredLayout, zoomed, redraws)
  }, [restoredLayout, redraws, zoomed, worktreeId, terminalManager, reconcileLayout])
}
