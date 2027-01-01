import { useLayoutEffect, useRef, type RefObject } from 'react'
import {
  matchesDragPointerEnd,
  matchesDragPointerMove,
  type DragPointerSession
} from '@/components/sidebar/worktree-list/drag/drag-pointer-match'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { readBotFolders, saveFolders } from './bot-folder-storage'
import { botFolderKey, isBotFolderKey } from '#shared/bots/folders/bot-folder-tree'
import {
  isBotPin,
  moveBotPin,
  resolvePinDrop,
  stillDrops,
  type PinRelease
} from '../sidebar/ordering/bot-pins'
import {
  indexBotFolders,
  listBotFolders,
  moveToFolder,
  serializeFolderLayout,
  type FolderLayout
} from './bot-sidebar-folders'
import { botFolderDragTargetAt, botFolderDropIndicator } from './bot-folder-drag-target'
import { applyFolderReorderDrop, manualDropBase, type DropOrder } from './bot-folder-reorder-drop'
import { folderOf, planFolderDrop } from './bot-folder-drop-plan'
import {
  captureBotSortSwitchGuard,
  switchBotSortToManualAfterDrop
} from '../sidebar/ordering/bot-manual-sort-switch'
import type { BotSidebarSelectionEntry as Entry } from '../sidebar/ordering/use-bot-sidebar-selection'

export type FolderDrag = {
  layout: FolderLayout
  /** The entries a drop may place, also those in other windows, so it keeps their places. */
  order: readonly string[]
  visibleEntries: readonly Entry[]
  selectedEntries: readonly Entry[]
  clearSelection: () => void
}

export function useBotFolderDrag(
  listRef: RefObject<HTMLDivElement | null>,
  id: string | null,
  sessionRef: RefObject<DragPointerSession | null>,
  layout: FolderLayout,
  manual: boolean
) {
  const last = useRef<{ session: DragPointerSession; point: PointerEvent } | null>(null)
  useLayoutEffect(() => {
    const list = listRef.current
    const session = sessionRef.current
    if (!id || !session) {
      last.current = null
      return
    }
    if (!list) {
      return
    }
    const { byKey } = indexBotFolders(layout.folders)
    let marked: HTMLElement | undefined
    let frame: number | undefined
    function scheduleDraw() {
      if (frame === undefined) {
        frame = requestAnimationFrame(draw)
      }
    }
    function draw() {
      frame = undefined
      const pointer = last.current
      if (!list || !id || pointer?.session !== session || sessionRef.current !== session) {
        return
      }
      const target = botFolderDragTargetAt(list, pointer.point, id, byKey)
      const mark = target && botFolderDropIndicator(list, target, id, layout, manual)
      if (marked && marked === mark?.element && marked.dataset.botFolderDrop === mark.position) {
        return
      }
      marked?.removeAttribute('data-bot-folder-drop')
      marked = mark?.element
      if (mark) {
        mark.element.dataset.botFolderDrop = mark.position
      }
    }
    function move(event: PointerEvent) {
      if (session && sessionRef.current === session && matchesDragPointerMove(session, event)) {
        last.current = { session, point: event }
        scheduleDraw()
      }
    }
    function clearIndicator() {
      if (frame !== undefined) {
        cancelAnimationFrame(frame)
        frame = undefined
      }
      marked?.removeAttribute('data-bot-folder-drop')
      marked = undefined
    }
    function end(event: PointerEvent) {
      if (session && matchesDragPointerEnd(session, event)) {
        last.current = null
        clearIndicator()
      }
    }
    if (last.current?.session === session) {
      scheduleDraw()
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end, true)
    window.addEventListener('pointercancel', end, true)
    list.addEventListener('scroll', scheduleDraw)
    return () => {
      clearIndicator()
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end, true)
      window.removeEventListener('pointercancel', end, true)
      list.removeEventListener('scroll', scheduleDraw)
    }
  }, [id, listRef, layout, manual, sessionRef])
}

function restoreFolderLayout(before: FolderLayout, after: FolderLayout): () => Promise<boolean> {
  const afterSignature = serializeFolderLayout(after)
  return async () => {
    let skipped = false
    const saved = await saveFolders((current) => {
      if (serializeFolderLayout(current) !== afterSignature) {
        skipped = true
        return current
      }
      return before
    })
    return saved || skipped
  }
}

function dropOrder({ layout, order, visibleEntries }: FolderDrag): DropOrder {
  const partial = isSecondaryAppWindow()
  const folders = partial ? listBotFolders(layout).map(({ folder }) => botFolderKey(folder.id)) : []
  return {
    savedOrder: order,
    visibleOrder: [...folders, ...visibleEntries.map(({ id }) => id)],
    partial
  }
}

export function dropInBotFolders(
  event: PointerEvent,
  id: string,
  list: HTMLElement | null,
  drag: FolderDrag | undefined,
  keys: readonly string[],
  canReorder: boolean,
  manual: boolean,
  pins: readonly string[] = []
): void {
  if (!list || !canReorder) {
    return
  }
  const target = botFolderDragTargetAt(list, event, id, indexBotFolders(readBotFolders()).byKey)
  if (!target) {
    return
  }
  if (target.relativeTo && isBotPin(id) && isBotPin(target.relativeTo)) {
    const rest = pins.filter((key) => key !== id)
    moveBotPin(pins, id, rest.indexOf(target.relativeTo) + Number(target.after))
    return
  }
  const release = { target, keys, grabbedId: id, direct: true }
  const drop = resolvePinDrop(release)
  if (drop && drag) {
    saveFolderDrop(drop.target, drag, drop.keys, manual, release)
  }
}

export function saveFolderDrop(
  target: Parameters<typeof planFolderDrop>[1],
  drag: FolderDrag,
  keys: readonly string[],
  manual: boolean,
  release: PinRelease = { target, keys, grabbedId: keys[0]!, direct: true }
): void {
  const [first] = keys
  const { folder, relativeTo, after } = target
  if (!first || (relativeTo && keys.includes(relativeTo))) {
    return
  }
  const folderDrag = isBotFolderKey(first)
  const sortGuard = captureBotSortSwitchGuard()
  let switchesToManual = false
  let beforeLayout: FolderLayout | null = null
  let afterLayout: FolderLayout | null = null
  void saveFolders((layout) => {
    if (
      !stillDrops(release, { target, keys }) ||
      (relativeTo !== undefined && folder !== undefined && folderOf(layout, relativeTo) !== folder)
    ) {
      return layout
    }
    if (folderDrag && relativeTo !== undefined && after !== undefined) {
      const result = applyFolderReorderDrop(layout, first, relativeTo, after, {
        manual,
        ...dropOrder(drag)
      })
      switchesToManual = result.switchesToManual
      beforeLayout = layout
      afterLayout = result.layout
      return result.layout
    }
    const plan = planFolderDrop(layout, target, keys, manual)
    switchesToManual = plan.switchesToManual
    const { base, order } = switchesToManual
      ? manualDropBase(layout, dropOrder(drag))
      : { base: layout, order: drag.order }
    const moved = moveToFolder(base, keys, plan.place, order)
    if (moved === base) {
      switchesToManual = false
      return layout
    }
    beforeLayout = layout
    afterLayout = moved
    return moved
  }).then(
    (saved) => {
      const canSwitch = sortGuard.shouldSwitch()
      sortGuard.release()
      if (saved) {
        if (!folderDrag) {
          drag.clearSelection()
        }
        if (switchesToManual && canSwitch && beforeLayout && afterLayout) {
          switchBotSortToManualAfterDrop({
            onRestore: restoreFolderLayout(beforeLayout, afterLayout)
          })
        }
      }
    },
    () => sortGuard.release()
  )
}
