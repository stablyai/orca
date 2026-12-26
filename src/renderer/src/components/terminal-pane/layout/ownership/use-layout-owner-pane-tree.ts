import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useAppStore } from '@/store/index'
import {
  frameDrawnServerEnvironmentId,
  pairedServerMirrors
} from '@/runtime/workspace-layout/frames/paired-server-workspace'
import { registerMountedPaneTreeReconciler } from '@/runtime/workspace-layout/frames/mounted-pane-tree-reconcilers'
import {
  isTabPaneTreeHeld,
  onTabPaneTreeRedraw,
  requestTabPaneTreeRedraw
} from '@/runtime/workspace-layout/intents/layout-owner-pane-tree-holds'
import type { TerminalLayoutSnapshot } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { isHostAuthoritativeLayout } from '../reconciliation/terminal-live-layout-reconciliation'
import {
  detachMovedPane,
  frameEqualizedPanes,
  reconcileMountedPanesToLayout
} from '../reconciliation/terminal-pane-frame-reconciliation'
import { withoutLayoutPersist } from '../persistence/without-layout-persist'
import { collectLeafIds } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import {
  hasPendingPaneStart,
  resolveTerminalLayoutActiveLeafId
} from '@/lib/terminal/layout/terminal-layout-active-leaf'
import type { TerminalPaneGroups } from '../../controller/terminal-pane-groups'

type ReconciledLayoutRecord = {
  manager: NonNullable<TerminalPaneGroups['mount']['terminalManager']>
  layout: TerminalLayoutSnapshot
  persistedLayout: TerminalLayoutSnapshot | undefined
  zoomed: boolean
  redraws: number
  /** Panes still mounted though the tree dropped them: another tab may show them only later. */
  departedPanes: { id: number; leafId: string }[]
}

const showsDepartedPane = (last: ReconciledLayoutRecord | null): boolean =>
  Boolean(
    last?.departedPanes.some(({ leafId }) => last.manager.getNumericIdForLeaf(leafId) !== null)
  )

function syncReconciledActiveLeafId(
  tabId: string,
  manager: NonNullable<TerminalPaneGroups['mount']['terminalManager']>,
  setTabLayout: TerminalPaneGroups['storeActions']['setTabLayout']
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

/** Local tabs follow main’s framed tree; paired tabs take its shape and ratios while host reconciliation adds and closes their panes. Pending local commands hold their tab until answered. */
export function useLayoutOwnerPaneTree({
  tabSurface,
  paneHost,
  expansion,
  savedTab,
  storeActions,
  persistence,
  closeActions,
  mount
}: Pick<
  TerminalPaneGroups,
  | 'tabSurface'
  | 'paneHost'
  | 'expansion'
  | 'savedTab'
  | 'storeActions'
  | 'persistence'
  | 'closeActions'
  | 'mount'
>): void {
  const { isolatedPaneKey, tabId, worktreeId } = tabSurface
  const { managerRef, paneTransportsRef } = paneHost
  const { expandedPaneId, expandedPaneIdRef } = expansion
  const { restoredLayout } = savedTab
  const { setTabLayout } = storeActions
  const { suppressLayoutPersistRef } = persistence
  const { closePaneLocally } = closeActions
  const { terminalManager } = mount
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
  /** Main equalized the panes while this window still showed a closed or an expanded one. */
  const equalSizesDueRef = useRef(false)

  const reconcileLayout = useCallback(
    (layout: TerminalLayoutSnapshot, isZoomed: boolean, redrawCount: number): void => {
      const manager = managerRef.current
      if (!terminalManager || manager !== terminalManager || isTabPaneTreeHeld(tabId)) {
        return
      }
      const state = useAppStore.getState()
      // By host kind, as frames decide it: a paired-server tab may not have bound a remote PTY yet.
      const hostOwnsPanes =
        pairedServerMirrors(state)(worktreeId) ||
        isHostAuthoritativeLayout({
          isWebClient: isWebClientLocation(),
          ptyIdsByLeafId: layout.ptyIdsByLeafId
        })
      if (hostOwnsPanes && frameDrawnServerEnvironmentId(state, worktreeId) === null) {
        return
      }
      // A moved live pane never sends an exit. Detach only if another tab owns that exact binding.
      const movedToAnotherTab = (paneId: number, leafId: string): boolean => {
        const ptyId = paneTransportsRef.current.get(paneId)?.getPtyId()
        return Boolean(
          ptyId &&
          state.tabsByWorktree[worktreeId]?.some(
            (tab) =>
              tab.id !== tabId &&
              state.terminalLayoutsByTabId[tab.id]?.ptyIdsByLeafId?.[leafId] === ptyId
          )
        )
      }
      const previous = lastReconciledRef.current
      if (
        previous &&
        previous.manager === manager &&
        previous.zoomed === isZoomed &&
        previous.redraws === redrawCount &&
        (previous.layout === layout || previous.persistedLayout === layout) &&
        !previous.departedPanes.some((pane) => movedToAnotherTab(pane.id, pane.leafId))
      ) {
        return
      }
      const isExpanded = expandedPaneIdRef.current !== null || isZoomed
      const shown = layout.root && new Set(collectLeafIds(layout.root))
      const departedPanes = () =>
        shown ? manager.getPanes().filter((pane) => !shown.has(pane.leafId)) : []
      if (hostOwnsPanes) {
        for (const pane of departedPanes()) {
          if (movedToAnotherTab(pane.id, pane.leafId)) {
            withoutLayoutPersist(suppressLayoutPersistRef, () =>
              detachMovedPane(manager, pane.id, layout, true)
            )
          }
        }
        if (layout.root && !isExpanded) {
          manager.applyLayoutGeometry(layout.root, true)
        }
      } else {
        // Main already saved and framed this layout: suppress PaneManager layout write-backs during reconciliation.
        const changed = withoutLayoutPersist(suppressLayoutPersistRef, () =>
          reconcileMountedPanesToLayout({
            tabId,
            manager,
            layout,
            movedToAnotherTab,
            closePane: (paneId, leafId, kind) => {
              if (kind === 'user') {
                closePaneLocally(paneId, leafId, 'user')
              } else {
                // An exited pane closes as the window's exit path closes it: no user-close clean-up.
                manager.closePane(paneId)
              }
            },
            isExpanded,
            isAttached: (paneId) => Boolean(paneTransportsRef.current.get(paneId)?.getPtyId())
          })
        )
        if (changed) {
          syncReconciledActiveLeafId(tabId, manager, setTabLayout)
        }
      }
      if (previous && frameEqualizedPanes(previous.layout.root, layout.root)) {
        equalSizesDueRef.current = isExpanded || departedPanes().length > 0
      }
      lastReconciledRef.current = {
        manager,
        layout,
        persistedLayout: useAppStore.getState().terminalLayoutsByTabId[tabId],
        zoomed: isZoomed,
        redraws: redrawCount,
        departedPanes: departedPanes().map(({ id, leafId }) => ({ id, leafId }))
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
      registerMountedPaneTreeReconciler(tabId, {
        reconcile: () => {
          const layout = useAppStore.getState().terminalLayoutsByTabId[tabId]
          if (!layout) {
            return
          }
          const nextZoomed = layout.expandedLeafId != null || isolatedPaneKey !== null
          reconcileLayout(layout, nextZoomed, redraws)
        },
        awaitsMovedPane: () => showsDepartedPane(lastReconciledRef.current)
      }),
    [isolatedPaneKey, reconcileLayout, redraws, tabId]
  )

  // Before paint: a pane main's frame adds is drawn in the frame that brought it, not one later.
  useLayoutEffect(() => {
    reconcileLayout(restoredLayout, zoomed, redraws)
  }, [restoredLayout, redraws, zoomed, worktreeId, terminalManager, reconcileLayout])

  useLayoutEffect(() => {
    if (
      equalSizesDueRef.current &&
      !zoomed &&
      expandedPaneId === null &&
      !showsDepartedPane(lastReconciledRef.current)
    ) {
      equalSizesDueRef.current = false
      // The close or collapse here saved the window's old sizes; a saved zoom's end redraws above.
      if (!wasZoomed.current) {
        requestTabPaneTreeRedraw(tabId)
      }
    }
  })
}
