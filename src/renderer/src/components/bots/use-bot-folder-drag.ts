// Drags a bot between folders beside the reorder drag, which only reorders within one list.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import {
  isProjectGroupHeaderActionTarget,
  isProjectGroupHeaderDragHandleTarget,
  PROJECT_GROUP_HEADER_DRAG_THRESHOLD_PX
} from '@/components/sidebar/worktree-list/drag/project-group-header-drag-contract'
import {
  createSidebarDragPreview,
  updateSidebarDragPreviewPosition
} from '@/components/sidebar/worktree-list/drag/worktree-sidebar-pointer-drag-dom'
import { hasPointerBeenReleased } from '@/components/sidebar/worktree-list/drag/header-drag-pointer-release'
import { swallowNextClickOnDragHandle } from '@/components/sidebar/worktree-list/drag/header-drag-click-swallow'
import { useHeaderDragBodyCursor } from '@/components/sidebar/worktree-list/drag/header-drag-body-cursor'
import { getWorktreeSidebarDragAutoscroll } from '@/components/sidebar/worktree-list/drag/worktree-sidebar-drag-autoscroll'
import {
  requestVirtualizedScrollAnchorRecord,
  supersedeVirtualizedScrollAnchorRestore
} from '@/lib/list-interaction/virtualized-scrolling/requestVirtualizedScrollAnchorRecord'

export type BotFolderDragState = {
  botKey: string
  from: string | null
  /** Where a drop would put the bot: a folder id, null for loose, undefined for nowhere new. */
  target: string | null | undefined
  /** This drag draws its own floating copy, so the source row hides for it. */
  ownPreview: boolean
}

/** What the pointer is over: a folder header's middle, a row's folder ('' loose), or the empty space below the rows. */
export function botFolderDropAt(
  list: HTMLElement | null,
  x: number,
  y: number,
  /** A top-level row that reorders: a header's edges place it around the folder instead. */
  edgesReorder: boolean
): string | null | undefined {
  const element = document.elementFromPoint(x, y)
  if (!list || !element || !list.contains(element)) {
    return undefined
  }
  const header = element.closest<HTMLElement>('[data-bot-folder-drop]')
  if (header) {
    // Its top and bottom quarters reorder around the folder; only the middle drops into it.
    const { top, height } = header.getBoundingClientRect()
    const edge = height / 4
    return edgesReorder && (y < top + edge || y > top + height - edge)
      ? undefined
      : (header.dataset.botFolderDrop ?? undefined)
  }
  const zone = element.closest<HTMLElement>('[data-bot-folder-zone]')
  if (zone) {
    return zone.dataset.botFolderZone || null
  }
  // A gap between rows is nowhere new; only the space under the last row is loose.
  const last = [...list.querySelectorAll('[data-bot-folder-zone], [data-bot-folder-drop]')].at(-1)
  return !last || y > last.getBoundingClientRect().bottom ? null : undefined
}

export function useBotFolderDrag({
  getList,
  onMove
}: {
  getList: () => HTMLElement | null
  onMove: (botKey: string, folderId: string | null) => void
}): {
  state: BotFolderDragState | null
  /** Read by the reorder's commit: whether a folder move just took this drop. */
  tookDrop: () => boolean
  onPointerDown: (
    event: PointerEvent<HTMLElement>,
    botKey: string,
    from: string | null,
    ownPreview: boolean
  ) => void
} {
  const [state, setState] = useState<BotFolderDragState | null>(null)
  const movedRef = useRef(false)
  const releaseRef = useRef<(() => void) | null>(null)
  const onMoveRef = useRef(onMove)
  const getListRef = useRef(getList)
  useLayoutEffect(() => {
    onMoveRef.current = onMove
    getListRef.current = getList
  })
  const tookDrop = useCallback(() => movedRef.current, [])
  useEffect(() => () => releaseRef.current?.(), [])
  useHeaderDragBodyCursor(state?.ownPreview === true)

  const onPointerDown = useCallback(
    (
      event: PointerEvent<HTMLElement>,
      botKey: string,
      from: string | null,
      ownPreview: boolean
    ) => {
      movedRef.current = false
      if (
        event.button !== 0 ||
        !isProjectGroupHeaderDragHandleTarget(event.target, event.currentTarget) ||
        isProjectGroupHeaderActionTarget(event.target, event.currentTarget)
      ) {
        return
      }
      releaseRef.current?.()
      const row = event.currentTarget
      const { pointerId } = event
      const start = { x: event.clientX, y: event.clientY }
      let promoted = false
      let target: string | null | undefined
      let preview: ReturnType<typeof createSidebarDragPreview> | null = null
      let pointer = start
      let frame: number | null = null
      let lastFrameTime: number | null = null
      // Each frame: scroll at the list's edges (the reorder scrolls itself when it runs), then re-aim,
      // as rows move under a still pointer while the list scrolls.
      const onFrame = (frameTime: number): void => {
        const list = getListRef.current()
        if (ownPreview && list) {
          const autoscroll = getWorktreeSidebarDragAutoscroll({
            point: { clientX: pointer.x, clientY: pointer.y },
            containerRect: list.getBoundingClientRect(),
            scrollTop: list.scrollTop,
            scrollHeight: list.scrollHeight,
            clientHeight: list.clientHeight,
            elapsedMs: frameTime - (lastFrameTime ?? frameTime)
          })
          if (autoscroll) {
            supersedeVirtualizedScrollAnchorRestore(list, autoscroll.scrollTop)
            list.scrollTop = autoscroll.scrollTop
            requestVirtualizedScrollAnchorRecord(list)
          }
        }
        lastFrameTime = frameTime
        update(pointer.x, pointer.y)
        frame = window.requestAnimationFrame(onFrame)
      }
      const update = (x: number, y: number): void => {
        const at = botFolderDropAt(getListRef.current(), x, y, from === null && !ownPreview)
        target = at === from ? undefined : at
        setState((prev) =>
          prev?.botKey === botKey && prev.target === target
            ? prev
            : { botKey, from, target, ownPreview }
        )
      }
      const onPointerMove = (move: globalThis.PointerEvent): void => {
        if (move.pointerId !== pointerId) {
          return
        }
        // A pointerup the window never saw (released outside it) ends the drag here.
        if (hasPointerBeenReleased(move)) {
          finish(false)
          return
        }
        if (!promoted) {
          const dx = move.clientX - start.x
          const dy = move.clientY - start.y
          const threshold = PROJECT_GROUP_HEADER_DRAG_THRESHOLD_PX
          if (dx * dx + dy * dy < threshold * threshold) {
            return
          }
          promoted = true
          frame = window.requestAnimationFrame(onFrame)
          if (ownPreview) {
            preview = createSidebarDragPreview({
              sourceRow: row,
              pointerX: move.clientX,
              pointerY: move.clientY,
              draggedCount: 1
            })
          }
        }
        if (preview) {
          updateSidebarDragPreviewPosition({
            ...preview,
            pointerX: move.clientX,
            pointerY: move.clientY
          })
        }
        pointer = { x: move.clientX, y: move.clientY }
        update(pointer.x, pointer.y)
      }
      const finish = (commit: boolean): void => {
        release()
        if (!promoted) {
          return
        }
        if (ownPreview) {
          swallowNextClickOnDragHandle(row)
        }
        if (commit && target !== undefined) {
          // Only for this pointerup, so the reorder drop it races is skipped and no later one is.
          movedRef.current = true
          window.setTimeout(() => {
            movedRef.current = false
          }, 0)
          onMoveRef.current(botKey, target)
        }
      }
      const onPointerUp = (up: globalThis.PointerEvent): void => {
        if (up.pointerId === pointerId) {
          // Aim at where it was released, in case the list moved since the last frame.
          if (promoted) {
            update(up.clientX, up.clientY)
          }
          finish(true)
        }
      }
      const onPointerCancel = (cancel: globalThis.PointerEvent): void => {
        if (cancel.pointerId === pointerId) {
          finish(false)
        }
      }
      const onKeyDown = (key: KeyboardEvent): void => {
        if (key.key === 'Escape') {
          finish(false)
        }
      }
      const onBlur = (): void => finish(false)
      const release = (): void => {
        window.removeEventListener('pointermove', onPointerMove)
        window.removeEventListener('pointerup', onPointerUp)
        window.removeEventListener('pointercancel', onPointerCancel)
        window.removeEventListener('keydown', onKeyDown)
        window.removeEventListener('blur', onBlur)
        if (frame !== null) {
          window.cancelAnimationFrame(frame)
        }
        preview?.preview.remove()
        preview = null
        releaseRef.current = null
        setState(null)
      }
      // Added before the reorder arms its own listeners, so this drop is decided before its commit reads it.
      window.addEventListener('pointermove', onPointerMove)
      window.addEventListener('pointerup', onPointerUp)
      window.addEventListener('pointercancel', onPointerCancel)
      window.addEventListener('keydown', onKeyDown)
      window.addEventListener('blur', onBlur)
      releaseRef.current = release
    },
    []
  )

  return { state, tookDrop, onPointerDown }
}
