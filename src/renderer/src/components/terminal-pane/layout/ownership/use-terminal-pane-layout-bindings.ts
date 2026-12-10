import { useCallback } from 'react'
import { useAppStore } from '../../../../store/index'
import { EMPTY_LAYOUT } from '../empty-terminal-layout'
import { resolveTerminalLayoutActiveLeafId } from './terminal-layout-active-leaf'
import { shouldIgnoreStalePanePtyLayoutBinding } from '../../pty-connection/reattach/pane-pty-layout-binding'
import { useExpandCollapseActions } from '../expand/expanded-pane-layout'
import { notifyQueuedRestartPaneBound } from '../../account-restart/pane-account-restart-readiness'
import type { TerminalPaneLayoutController } from '../persistence/use-terminal-pane-layout-persistence'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'

export function useTerminalPaneLayoutBindings(controller: TerminalPaneLayoutController) {
  const {
    containerRef,
    expandedPaneIdRef,
    expandedStyleSnapshotRef,
    managerRef,
    paneTransportsRef,
    pendingPaneSizeRefreshFrameIdsRef,
    persistLayoutSnapshot,
    setExpandedPaneId,
    setTabLayout,
    setTabPaneExpanded,
    tabId
  } = controller
  const writePanePtyLayoutBindingForLeaf = useCallback(
    (
      leafId: string,
      ptyId: string | null,
      repairActiveLeafOnClear: boolean,
      sourcePaneId?: number
    ): void => {
      const existingLayout = useAppStore.getState().terminalLayoutsByTabId[tabId] ?? EMPTY_LAYOUT
      const { ptyIdsByLeafId: _existingPtyIdsByLeafId, ...layoutWithoutPtyBindings } =
        existingLayout
      const existingBindings = existingLayout.ptyIdsByLeafId ?? {}

      if (ptyId && sourcePaneId !== undefined) {
        const currentTransportPtyId = paneTransportsRef.current.get(sourcePaneId)?.getPtyId()
        const tabPtyId = Object.values(useAppStore.getState().tabsByWorktree)
          .flat()
          .find((tab) => tab.id === tabId)?.ptyId
        if (
          currentTransportPtyId &&
          currentTransportPtyId !== ptyId &&
          shouldIgnoreStalePanePtyLayoutBinding({
            existingPtyId: existingBindings[leafId],
            nextPtyId: ptyId,
            tabPtyId
          })
        ) {
          return
        }
      }

      if (ptyId) {
        // Why: a new split is selected before its shell binds, so persistence kept a bound sibling.
        const isManagerActiveLeaf = managerRef.current?.getActivePane()?.leafId === leafId
        setTabLayout(tabId, {
          ...layoutWithoutPtyBindings,
          ...(isManagerActiveLeaf ? { activeLeafId: leafId } : {}),
          ptyIdsByLeafId: { ...existingBindings, [leafId]: ptyId }
        })
        notifyQueuedRestartPaneBound(tabId, ptyId)
        return
      }
      // Why: main's close frame already dropped this leaf; rewriting the layout would be a no-op save.
      if (
        ORCA_LAYOUT_OWNER_IS_MAIN &&
        !Object.hasOwn(existingBindings, leafId) &&
        !repairActiveLeafOnClear
      ) {
        return
      }
      const nextBindings = { ...existingBindings }
      delete nextBindings[leafId]
      const nextLayout = {
        ...layoutWithoutPtyBindings,
        ...(Object.keys(nextBindings).length > 0 ? { ptyIdsByLeafId: nextBindings } : {})
      }
      if (
        repairActiveLeafOnClear &&
        existingLayout.activeLeafId === leafId &&
        Object.keys(nextBindings).length > 0
      ) {
        nextLayout.activeLeafId = resolveTerminalLayoutActiveLeafId({
          root: nextLayout.root,
          activeLeafId: nextLayout.activeLeafId,
          ptyIdsByLeafId: nextBindings
        })
      }
      setTabLayout(tabId, nextLayout)
    },
    [setTabLayout, tabId, paneTransportsRef, managerRef]
  )
  const writePanePtyLayoutBinding = useCallback(
    (paneId: number, ptyId: string | null, repairActiveLeafOnClear: boolean): void => {
      const leafId = managerRef.current?.getLeafId(paneId)
      if (!leafId) {
        return
      }
      writePanePtyLayoutBindingForLeaf(leafId, ptyId, repairActiveLeafOnClear, paneId)
    },
    [managerRef, writePanePtyLayoutBindingForLeaf]
  )
  const syncPanePtyLayoutBinding = useCallback(
    (paneId: number, ptyId: string | null): void => {
      writePanePtyLayoutBinding(paneId, ptyId, false)
    },
    [writePanePtyLayoutBinding]
  )
  const syncPanePtyLayoutBindingForLeaf = useCallback(
    (leafId: string, ptyId: string | null, sourcePaneId: number): void => {
      writePanePtyLayoutBindingForLeaf(leafId, ptyId, false, sourcePaneId)
    },
    [writePanePtyLayoutBindingForLeaf]
  )
  const clearExitedPanePtyLayoutBindingForLeaf = useCallback(
    (leafId: string, exitedPtyId: string): void => {
      const existingLayout = useAppStore.getState().terminalLayoutsByTabId[tabId] ?? EMPTY_LAYOUT
      const { ptyIdsByLeafId: _existingPtyIdsByLeafId, ...layoutWithoutPtyBindings } =
        existingLayout
      const existingBindings = existingLayout.ptyIdsByLeafId ?? {}
      if (existingBindings[leafId] !== exitedPtyId) {
        return
      }
      const nextBindings = { ...existingBindings }
      delete nextBindings[leafId]
      setTabLayout(tabId, {
        ...layoutWithoutPtyBindings,
        activeLeafId: resolveTerminalLayoutActiveLeafId({
          root: existingLayout.root,
          activeLeafId: existingLayout.activeLeafId,
          ptyIdsByLeafId: nextBindings
        }),
        ...(Object.keys(nextBindings).length > 0 ? { ptyIdsByLeafId: nextBindings } : {})
      })
    },
    [setTabLayout, tabId]
  )
  const clearExitedPanePtyLayoutBinding = useCallback(
    (paneId: number, exitedPtyId: string): void => {
      const leafId = managerRef.current?.getLeafId(paneId)
      if (!leafId) {
        return
      }
      clearExitedPanePtyLayoutBindingForLeaf(leafId, exitedPtyId)
    },
    [clearExitedPanePtyLayoutBindingForLeaf, managerRef]
  )

  const {
    setExpandedPane,
    restoreExpandedLayout,
    refreshPaneSizes,
    syncExpandedLayout,
    toggleExpandPane
  } = useExpandCollapseActions({
    expandedPaneIdRef,
    expandedStyleSnapshotRef,
    containerRef,
    managerRef,
    pendingPaneSizeRefreshFrameIdsRef,
    setExpandedPaneId,
    setTabPaneExpanded,
    tabId,
    persistLayoutSnapshot
  })

  return {
    writePanePtyLayoutBindingForLeaf,
    writePanePtyLayoutBinding,
    syncPanePtyLayoutBinding,
    syncPanePtyLayoutBindingForLeaf,
    clearExitedPanePtyLayoutBindingForLeaf,
    clearExitedPanePtyLayoutBinding,
    setExpandedPane,
    restoreExpandedLayout,
    refreshPaneSizes,
    syncExpandedLayout,
    toggleExpandPane
  }
}

export type TerminalPaneBindingController = TerminalPaneLayoutController &
  ReturnType<typeof useTerminalPaneLayoutBindings>
