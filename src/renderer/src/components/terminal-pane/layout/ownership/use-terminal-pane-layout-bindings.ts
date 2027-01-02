import { toggleWorkspacePaneExpansion } from '@/components/tab-group/expanded-tab-group'
import { useCallback } from 'react'
import { useAppStore } from '../../../../store/index'
import { EMPTY_LAYOUT } from '../empty-terminal-layout'
import { resolveTerminalLayoutActiveLeafId } from '@/lib/terminal/layout/terminal-layout-active-leaf'
import { shouldIgnoreStalePanePtyLayoutBinding } from '../../pty-connection/reattach/pane-pty-layout-binding'
import { useExpandCollapseActions } from '../expand/expanded-pane-layout'
import { notifyQueuedRestartPaneBound } from '../../account-restart/pane-account-restart-readiness'
import type { TerminalPaneGroups } from '../../controller/terminal-pane-groups'

export function useTerminalPaneLayoutBindings({
  tabSurface,
  paneHost,
  expansion,
  storeActions,
  persistence
}: Pick<
  TerminalPaneGroups,
  'tabSurface' | 'paneHost' | 'expansion' | 'storeActions' | 'persistence'
>) {
  const { tabId, worktreeId, isolatedPaneKey, showSplitButton } = tabSurface
  const { containerRef, managerRef, paneTransportsRef } = paneHost
  const {
    expandedPaneIdRef,
    expandedStyleSnapshotRef,
    pendingPaneSizeRefreshFrameIdsRef,
    setExpandedPaneId
  } = expansion
  const { setTabLayout, setTabPaneExpanded } = storeActions
  const { persistLayoutSnapshot } = persistence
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
      if (!Object.hasOwn(existingBindings, leafId) && !repairActiveLeafOnClear) {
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
    restructureWhileUnzoomed,
    toggleExpandPane: toggleLeaf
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

  const toggleExpandPane = useCallback(
    (paneId: number, options?: { focus?: boolean }) => {
      toggleLeaf(paneId, options)
      // A user expanding a terminal leaf should fill the workspace, even inside a split group.
      if (
        expandedPaneIdRef.current === paneId &&
        options?.focus !== false &&
        !isolatedPaneKey &&
        showSplitButton
      ) {
        toggleWorkspacePaneExpansion(worktreeId, tabId, { terminalLeaf: true })
      }
    },
    [toggleLeaf, expandedPaneIdRef, isolatedPaneKey, showSplitButton, worktreeId, tabId]
  )

  return {
    ptyBindings: {
      syncPanePtyLayoutBinding,
      syncPanePtyLayoutBindingForLeaf,
      clearExitedPanePtyLayoutBindingForLeaf,
      clearExitedPanePtyLayoutBinding
    },
    expandActions: {
      setExpandedPane,
      restoreExpandedLayout,
      refreshPaneSizes,
      syncExpandedLayout,
      restructureWhileUnzoomed,
      toggleExpandPane
    }
  }
}
