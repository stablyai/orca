import { useCallback, useMemo, useRef, useState, type RefObject } from 'react'
import {
  type CollisionDetection,
  type DragEndEvent,
  type DragMoveEvent,
  type DragOverEvent,
  type DragStartEvent,
  type UniqueIdentifier,
  useSensor,
  useSensors
} from '@dnd-kit/core'
import { useAppStore } from '../../../store/index'
import type { TabDragActivationSnapshot } from '../../../store/slices/tabs/tabs-slice-contract'
import { useHoveredTabInsertion, type HoveredTabInsertion } from './tab-insertion'
import { captureTabDragActivationSnapshot } from './tab-drag-preview-activation'
import { getDragPointer } from './tab-drag-pointer'
import { TabDragPointerSensor, type TabDragPointerSensorOptions } from './tab-drag-pointer-sensor'
import {
  captureTabGroupPanelGeometrySnapshot,
  type TabGroupPanelGeometrySnapshot
} from './tab-group-panel-split-target'
import { isTabDragData, type TabDragItemData } from './tab-drag-data'
import { useTabDragGestureLifecycle } from './tab-drag-gesture-lifecycle'
import { useTabDragHoverPreview, type HoveredTabDropTarget } from './tab-drag-hover-preview'
import { commitTabDragDrop } from './tab-drag-drop-commit'
import { resolveTabDragCollisions } from './tab-drag-collision'
import { useHeldTabDragEnd } from './use-held-tab-drag-end'
import { useTabWindowDrag } from './use-tab-window-drag'
import { appStoreActions } from '@/store/actions'
import {
  commitTabFolderDrag,
  isTabFolderDragData,
  resolveTabFolderInsertion
} from '../../tab-bar/folders/tab-folder-drag'

// Allow click jitter because tab activation waits until pointerup.
export const TAB_DRAG_ACTIVATION_DISTANCE_PX = 12

export function getTabPaneBodyDroppableId(groupId: string): UniqueIdentifier {
  return `tab-group-pane-body:${groupId}`
}

export function getTabDragActivationDistance(enabled: boolean): number {
  return enabled ? TAB_DRAG_ACTIVATION_DISTANCE_PX : Number.MAX_SAFE_INTEGER
}

export function useTabDragSplit({
  worktreeId,
  enabled = true
}: {
  worktreeId: string
  /** Disable drag activation for hidden retained worktrees without changing sensor count. */
  enabled?: boolean
}): {
  activeDrag: TabDragItemData | null
  collisionDetection: CollisionDetection
  hoveredDropTarget: HoveredTabDropTarget | null
  hoveredTabInsertion: HoveredTabInsertion | null
  isTabDragActiveRef: RefObject<boolean>
  /** A folder's label is dragged; the strip scrolls and undocks as for a tab, with no tab preview. */
  isFolderDragActive: boolean
  onDragCancel: () => void
  onDragEnd: (event: DragEndEvent) => void
  onDragMove: (event: DragMoveEvent) => void
  onDragOver: (event: DragOverEvent) => void
  onDragStart: (event: DragStartEvent) => void
  sensors: ReturnType<typeof useSensors>
  setDragRootNode: (node: HTMLDivElement | null) => void
  setTabPreviewNode: (node: HTMLDivElement | null) => void
} {
  const dropUnifiedTab = appStoreActions.dropUnifiedTab
  const [activeDrag, setActiveDrag] = useState<TabDragItemData | null>(null)
  const preDragActivationSnapshotRef = useRef<TabDragActivationSnapshot | null>(null)
  const tabDragActiveRef = useRef(false)
  const folderDragActiveRef = useRef(false)
  const [isFolderDragActive, setIsFolderDragActive] = useState(false)
  const dragGeometryRef = useRef<TabGroupPanelGeometrySnapshot | null>(null)
  const collisionDetection = useCallback<CollisionDetection>(
    (args) => resolveTabDragCollisions(args, worktreeId, dragGeometryRef.current),
    [worktreeId]
  )
  const clearDragStateRef = useRef<() => void>(() => {})
  const { setTabPreviewNode, isTabOutsideRef, followTab, dropTab, endTabFollow } =
    useTabWindowDrag()
  const tabInsertion = useHoveredTabInsertion(isTabDragData, getDragPointer)
  const showInsertion = tabInsertion.show
  const {
    acquireWebviewDragPassthrough,
    installMissedEndFallback,
    releaseMissedEndFallback,
    releaseWebviewDragPassthrough,
    setDragRootNode: setGestureRootNode
  } = useTabDragGestureLifecycle({ clearDragStateRef, tabDragActiveRef })
  const { holdDragEnd, abortHeldDragEnd, consumeHeldDragEnd } = useHeldTabDragEnd({
    worktreeId,
    tabDragActiveRef,
    dragGeometryRef,
    preDragActivationSnapshotRef,
    releaseMissedEndFallback,
    releaseWebviewDragPassthrough
  })
  const setDragRootNode = useCallback(
    (node: HTMLDivElement | null): void => {
      if (!node) {
        abortHeldDragEnd()
      }
      setGestureRootNode(node)
    },
    [abortHeldDragEnd, setGestureRootNode]
  )
  const {
    clear: clearHoveredDropTarget,
    handleDragUpdate,
    hoveredDropTarget
  } = useTabDragHoverPreview({
    worktreeId,
    preDragActivationSnapshotRef,
    dragGeometryRef,
    isTabOutsideRef,
    tabInsertion
  })

  // Use an impossible activation distance for hidden worktrees; changing sensor count changes dnd-kit effect dependency length.
  const activationDistance = getTabDragActivationDistance(enabled)
  // Why memoized: fresh options rebuild every tab's drag listeners and wake every tab through dnd-kit's context.
  const pointerSensorOptions = useMemo<TabDragPointerSensorOptions>(
    () => ({
      onWindowDrop: dropTab,
      onPointerMove: followTab,
      activationConstraint: { distance: activationDistance },
      ...(holdDragEnd ? { onHoldEnd: holdDragEnd } : {})
    }),
    [activationDistance, dropTab, followTab, holdDragEnd]
  )
  const pointerSensor = useSensor(TabDragPointerSensor, pointerSensorOptions)
  const sensors = useSensors(pointerSensor)

  const clearDragState = useCallback(() => {
    tabDragActiveRef.current = false
    folderDragActiveRef.current = false
    setIsFolderDragActive(false)
    endTabFollow()
    releaseWebviewDragPassthrough()
    releaseMissedEndFallback()
    setActiveDrag(null)
    clearHoveredDropTarget()
    tabInsertion.clear()
    preDragActivationSnapshotRef.current = null
    dragGeometryRef.current = null
  }, [
    clearHoveredDropTarget,
    endTabFollow,
    releaseMissedEndFallback,
    releaseWebviewDragPassthrough,
    tabInsertion
  ])
  clearDragStateRef.current = clearDragState

  const restorePreDragActivation = useCallback(() => {
    const snapshot = preDragActivationSnapshotRef.current
    if (!snapshot) {
      return
    }
    useAppStore.getState().restoreDragActivationSnapshot(worktreeId, snapshot)
  }, [worktreeId])

  const restoreSourceGroupAfterCrossGroupDrop = useCallback(
    (activeData: TabDragItemData) => {
      const snapshot = preDragActivationSnapshotRef.current
      if (!snapshot) {
        return
      }
      useAppStore.getState().restoreSourceGroupActiveTabAfterDrop({
        worktreeId,
        snapshot,
        sourceGroupId: activeData.groupId,
        movedTabId: activeData.unifiedTabId
      })
    },
    [worktreeId]
  )

  const finishDrag = useCallback(
    (restoreSnapshot: boolean, activeData?: TabDragItemData) => {
      if (restoreSnapshot) {
        restorePreDragActivation()
      } else if (activeData) {
        restoreSourceGroupAfterCrossGroupDrop(activeData)
      }
      clearDragState()
    },
    [clearDragState, restorePreDragActivation, restoreSourceGroupAfterCrossGroupDrop]
  )

  const onDragStart = useCallback(
    (event: DragStartEvent) => {
      abortHeldDragEnd()
      const dragData = event.active.data.current
      if (isTabFolderDragData(dragData) && dragData.worktreeId === worktreeId) {
        clearDragState()
        folderDragActiveRef.current = true
        setIsFolderDragActive(true)
        acquireWebviewDragPassthrough()
        return
      }
      if (!isTabDragData(dragData) || dragData.worktreeId !== worktreeId) {
        clearDragState()
        return
      }

      setActiveDrag(dragData)
      tabDragActiveRef.current = true
      installMissedEndFallback()
      dragGeometryRef.current = captureTabGroupPanelGeometrySnapshot(worktreeId)
      preDragActivationSnapshotRef.current = captureTabDragActivationSnapshot(worktreeId)
      acquireWebviewDragPassthrough()
    },
    [
      abortHeldDragEnd,
      acquireWebviewDragPassthrough,
      clearDragState,
      installMissedEndFallback,
      worktreeId
    ]
  )

  const onDragMove = useCallback(
    (event: DragMoveEvent) => {
      if (folderDragActiveRef.current) {
        showInsertion(resolveTabFolderInsertion(event))
        return
      }
      // A missed-end cleanup can run before dnd-kit delivers its last move.
      if (!tabDragActiveRef.current) {
        return
      }
      handleDragUpdate(event)
    },
    [handleDragUpdate, showInsertion]
  )

  const onDragOver = useCallback((_event: DragOverEvent) => {
    // onDragMove already resolves split/insertion targets; avoid duplicate work in the same frame.
  }, [])

  const onDragEnd = useCallback(
    (event: DragEndEvent) => {
      if (folderDragActiveRef.current) {
        commitTabFolderDrag(event)
        clearDragState()
        return
      }
      const settled = consumeHeldDragEnd()
      if (settled) {
        finishDrag(settled.restoreSnapshot, settled.sourceRestore)
        return
      }
      if (!tabDragActiveRef.current) {
        finishDrag(true)
        return
      }
      commitTabDragDrop({
        event,
        worktreeId,
        dragGeometryRef,
        dropUnifiedTab,
        finishDrag
      })
    },
    [clearDragState, consumeHeldDragEnd, dragGeometryRef, dropUnifiedTab, finishDrag, worktreeId]
  )

  // Escape/aborted drags arrive here without onDragEnd; clear previews and restore the snapshot.
  const onDragCancel = useCallback(() => {
    abortHeldDragEnd()
    finishDrag(true)
  }, [abortHeldDragEnd, finishDrag])

  return {
    activeDrag,
    collisionDetection,
    hoveredDropTarget,
    hoveredTabInsertion: tabInsertion.hoveredTabInsertion,
    isFolderDragActive,
    isTabDragActiveRef: tabDragActiveRef,
    onDragCancel,
    onDragEnd,
    onDragMove,
    onDragOver,
    onDragStart,
    sensors,
    setDragRootNode,
    setTabPreviewNode
  }
}
