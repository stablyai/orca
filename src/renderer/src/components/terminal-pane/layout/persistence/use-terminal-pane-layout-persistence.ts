import { usePaneScrollbackClear } from '../../snapshots/use-pane-scrollback-clear'
import { usePersistedPaneTitleActions } from '../../titles/use-persisted-pane-title-actions'
import { useSyntheticPaneTitlePruning } from '../../titles/use-synthetic-pane-title-pruning'
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { useAppStore } from '../../../../store/index'

import { serializeTerminalLayout } from '@/lib/terminal/layout/terminal-layout-dom-serialization'
import { shouldEqualizeTerminalSplits } from '@/lib/terminal/layout/terminal-split-preference'
import { mergeCapturedLeafState } from '@/lib/terminal/layout/merge-captured-leaf-state'
import {
  hasPendingPaneStart,
  resolveTerminalLayoutActiveLeafId
} from '@/lib/terminal/layout/terminal-layout-active-leaf'
import { isRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'

import type { TerminalPaneGroups } from '../../controller/terminal-pane-groups'

import {
  mergeLayoutTitlesByLeafId,
  retainLayoutScrollback
} from './terminal-pane-layout-snapshot-merge'
import { retireLeavesFromTerminalLayout } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-layout-leaf-retirement'

export function useTerminalPaneLayoutPersistence({
  tabSurface,
  paneHost,
  expansion,
  titles,
  layoutWrites,
  savedTab,
  chat,
  storeActions,
  launch
}: Pick<
  TerminalPaneGroups,
  | 'tabSurface'
  | 'paneHost'
  | 'expansion'
  | 'titles'
  | 'layoutWrites'
  | 'savedTab'
  | 'chat'
  | 'storeActions'
  | 'launch'
>) {
  const { tabId, worktreeId } = tabSurface
  const { containerRef, managerRef, paneTransportsRef } = paneHost
  const { expandedPaneIdRef } = expansion
  const { paneTitlesRef } = titles
  const { clearedScrollbackLeafIdsRef, remotePaneLayoutPusherRef, removedTitleLeafIdsRef } =
    layoutWrites
  const { chatLeafId, isChatViewMode } = chat
  const { setTabLayout } = storeActions
  // Exclude host-dropped layouts from writes while their panes finish exiting, or persistence can resurrect them.
  const hostRetiredLeafIdsRef = useRef<ReadonlySet<string>>(new Set())
  const suppressLayoutPersistRef = useRef(false)
  const chatOwnerRef = useRef({ chatLeafId, isChatViewMode })
  useLayoutEffect(() => {
    chatOwnerRef.current = { chatLeafId, isChatViewMode }
  }, [chatLeafId, isChatViewMode])
  const persistLayoutSnapshot = useCallback((): void => {
    const manager = managerRef.current
    const container = containerRef.current
    if (!manager || !container) {
      return
    }
    const activePaneId = manager.getActivePane()?.id ?? manager.getPanes()[0]?.id ?? null
    const leafIdByPaneId = manager.getLeafIdMap()
    let layout = serializeTerminalLayout(
      container,
      activePaneId,
      expandedPaneIdRef.current,
      leafIdByPaneId
    )
    const existing = useAppStore.getState().terminalLayoutsByTabId[tabId]
    const currentPanes = manager.getPanes()
    const currentLeafIds = new Set(currentPanes.map((pane) => pane.leafId))
    // PaneManager retains this callback for its entire mount.
    const { chatLeafId, isChatViewMode } = chatOwnerRef.current
    if (isChatViewMode && chatLeafId && currentPanes.some((pane) => pane.leafId === chatLeafId)) {
      layout.chatLeafId = chatLeafId
    }
    const clearedScrollbackLeafIds = clearedScrollbackLeafIdsRef.current
    const scrollbackPreserveLeafIds = new Set(
      [...currentLeafIds].filter((leafId) => !clearedScrollbackLeafIds.has(leafId))
    )
    retainLayoutScrollback(layout, existing, scrollbackPreserveLeafIds)
    const livePtyEntries = currentPanes
      .map(
        (pane) => [pane.leafId, paneTransportsRef.current.get(pane.id)?.getPtyId() ?? null] as const
      )
      .filter(
        (entry): entry is readonly [(typeof currentPanes)[number]['leafId'], string] =>
          entry[1] !== null
      )
    const mergedPtyIds = mergeCapturedLeafState({
      prior: existing?.ptyIdsByLeafId,
      fresh: Object.fromEntries(livePtyEntries),
      currentLeafIds
    })
    if (Object.keys(mergedPtyIds).length > 0) {
      layout.ptyIdsByLeafId = mergedPtyIds
    }
    const movedPtyIds = mergeCapturedLeafState({
      prior: existing?.movedPtyIdsByLeafId,
      fresh: {},
      currentLeafIds
    })
    if (Object.keys(movedPtyIds).length > 0) {
      layout.movedPtyIdsByLeafId = movedPtyIds
    }
    const paneStarts = useAppStore.getState().terminalPaneStartsByPaneKey
    layout.activeLeafId = resolveTerminalLayoutActiveLeafId({
      root: layout.root,
      activeLeafId: layout.activeLeafId,
      ptyIdsByLeafId: mergedPtyIds,
      isLeafPending: (leafId) => hasPendingPaneStart(paneStarts, tabId, leafId)
    })
    const removedTitleLeafIds = removedTitleLeafIdsRef.current
    const titlesByLeafId = mergeLayoutTitlesByLeafId(
      currentPanes,
      existing?.titlesByLeafId,
      paneTitlesRef.current,
      removedTitleLeafIds
    )
    if (Object.keys(titlesByLeafId).length > 0) {
      layout.titlesByLeafId = titlesByLeafId
    }
    const hostRetiredLeafIds = hostRetiredLeafIdsRef.current
    if (hostRetiredLeafIds.size > 0) {
      // Why: never retire the last pane here; the host drops a whole tab by itself.
      layout =
        retireLeavesFromTerminalLayout(
          layout,
          hostRetiredLeafIds,
          shouldEqualizeTerminalSplits()
        ) ?? layout
    }
    setTabLayout(tabId, layout)
    const hasRemotePane = Object.values(mergedPtyIds).some(
      (ptyId) => typeof ptyId === 'string' && isRemoteRuntimePtyId(ptyId)
    )
    if (hasRemotePane) {
      // Why: a host keeps its titles when the field is absent, so clearing the last one sends {}.
      const clearedEveryTitle =
        !layout.titlesByLeafId &&
        [...currentLeafIds].some((leafId) => removedTitleLeafIds.has(leafId))
      remotePaneLayoutPusherRef.current?.push({
        worktreeId,
        tabId,
        layout: clearedEveryTitle ? { ...layout, titlesByLeafId: {} } : layout
      })
    }
    for (const leafId of currentLeafIds) {
      clearedScrollbackLeafIds.delete(leafId)
    }
  }, [
    tabId,
    setTabLayout,
    worktreeId,
    clearedScrollbackLeafIdsRef,
    containerRef,
    expandedPaneIdRef,
    managerRef,
    paneTitlesRef,
    paneTransportsRef,
    remotePaneLayoutPusherRef,
    removedTitleLeafIdsRef
  ])

  useEffect(() => {
    // During a tab drop the previous DOM tree can still omit the incoming chat.
    if (
      isChatViewMode &&
      chatLeafId &&
      managerRef.current?.getNumericIdForLeaf(chatLeafId) === null
    ) {
      return
    }
    persistLayoutSnapshot()
  }, [chatLeafId, isChatViewMode, managerRef, persistLayoutSnapshot])

  const { clearPaneScrollback } = usePaneScrollbackClear({
    paneHost,
    layoutWrites,
    launch,
    persistLayoutSnapshot
  })

  const { changePaneTitle, showPaneTitle, removePaneTitle, handleClearPaneTitleShortcut } =
    usePersistedPaneTitleActions({
      tabSurface,
      paneHost,
      titles,
      layoutWrites,
      persistLayoutSnapshot
    })

  useSyntheticPaneTitlePruning({
    tabSurface,
    paneHost,
    titles,
    savedTab,
    storeActions,
    persistLayoutSnapshot
  })

  return {
    persistence: {
      hostRetiredLeafIdsRef,
      suppressLayoutPersistRef,
      persistLayoutSnapshot,
      clearPaneScrollback
    },
    titleActions: {
      changePaneTitle,
      showPaneTitle,
      removePaneTitle,
      handleClearPaneTitleShortcut
    }
  }
}
