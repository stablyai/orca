import { useLayoutEffect, type RefObject } from 'react'
import {
  matchesDragPointerEnd,
  matchesDragPointerMove,
  type DragPointerSession
} from '@/components/sidebar/worktree-list/drag/drag-pointer-match'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { saveFolders } from './bot-folder-storage'
import { botFolderKey, isBotFolderKey } from '../../../../shared/bots/bot-folder-tree'
import {
  botFolderPath,
  indexBotFolders,
  listBotFolders,
  moveToFolder,
  serializeFolderLayout,
  type BotFolder,
  type FolderPlacement,
  type FolderLayout
} from './bot-sidebar-folders'
import { applyFolderReorderDrop, manualDropBase, type DropOrder } from './bot-folder-reorder-drop'
import { folderOf, planFolderDrop } from './bot-folder-drop-plan'
import { captureBotSortSwitchGuard, switchBotSortToManualAfterDrop } from './bot-manual-sort-switch'
import type { BotSidebarSelectionEntry as Entry } from './use-bot-sidebar-selection'

export type FolderDrag = {
  layout: FolderLayout
  /** The entries a drop may place, also those in other windows, so it keeps their places. */
  order: readonly string[]
  visibleEntries: readonly Entry[]
  selectedEntries: readonly Entry[]
  clearSelection: () => void
}

function targetAt(
  list: HTMLElement,
  point: PointerEvent,
  dragId: string,
  byKey: ReadonlyMap<string, BotFolder>
): (FolderPlacement & { element: HTMLElement }) | null {
  const el = document.elementFromPoint(point.clientX, point.clientY)
  const rootTarget = el?.closest<HTMLElement>(
    '[data-sidebar-section-header="bots"],[data-bot-no-folder]'
  )
  if (rootTarget && (!isBotFolderKey(dragId) || byKey.has(dragId))) {
    return { element: rootTarget, folder: null }
  }
  const selector = '[data-bot-folder],[data-bot-sidebar-entry]'
  const element =
    el?.closest<HTMLElement>(selector) ??
    el?.closest('[data-bot-parent-folder]')?.querySelector<HTMLElement>(selector)
  if (!element || !list.contains(element)) {
    return null
  }
  const folder = element.dataset.botFolder
  const key = folder ? botFolderKey(folder) : element.dataset.botSidebarEntry
  if (!key || key === dragId) {
    return null
  }
  const ancestors = botFolderPath(byKey, key)
  if (ancestors.some((ancestor) => botFolderKey(ancestor.id) === dragId)) {
    return null
  }
  const header = folder ? element.querySelector<HTMLElement>('[data-bot-folder-header]') : null
  const rect = (header ?? element).getBoundingClientRect()
  const fraction = (point.clientY - rect.top) / Math.max(1, rect.height)
  if (folder && ((fraction >= 0.25 && fraction <= 0.75) || fraction > 1)) {
    return { element, folder }
  }
  const after = fraction > 0.5
  let indicator = element
  if (folder && after) {
    for (const row of list.querySelectorAll<HTMLElement>('[data-bot-parent-folder]')) {
      const parent = row.dataset.botParentFolder
      if (
        parent === folder ||
        (parent &&
          botFolderPath(byKey, botFolderKey(parent)).some((ancestor) => ancestor.id === folder))
      ) {
        indicator = row
      }
    }
    const tray = list.querySelector<HTMLElement>(':scope > [data-bot-no-folder]')
    const edge = tray ? tray.getBoundingClientRect().top : list.getBoundingClientRect().bottom
    if (indicator.getBoundingClientRect().bottom > edge) {
      indicator = tray ?? list
    }
  }
  return { element: indicator, folder: ancestors[0]?.id ?? null, relativeTo: key, after }
}

export function useBotFolderDrag(
  listRef: RefObject<HTMLDivElement | null>,
  id: string | null,
  sessionRef: RefObject<DragPointerSession | null>,
  folders: readonly BotFolder[] | undefined
) {
  useLayoutEffect(() => {
    const list = listRef.current
    const session = sessionRef.current
    if (!list || !id || !session || !folders) {
      return
    }
    const { byKey } = indexBotFolders(folders)
    let marked: HTMLElement | undefined
    let pointer: PointerEvent | null = null
    let frame: number | undefined
    function scheduleDraw() {
      if (frame === undefined) {
        frame = requestAnimationFrame(draw)
      }
    }
    function draw() {
      frame = undefined
      if (!list || !id || !pointer) {
        return
      }
      const target = targetAt(list, pointer, id, byKey)
      const position = target?.after === undefined ? 'inside' : target.after ? 'after' : 'before'
      if (marked && marked === target?.element && marked.dataset.botFolderDrop === position) {
        return
      }
      marked?.removeAttribute('data-bot-folder-drop')
      marked = target?.element
      if (target) {
        target.element.dataset.botFolderDrop = position
      }
    }
    function move(event: PointerEvent) {
      if (session && matchesDragPointerMove(session, event)) {
        pointer = event
        scheduleDraw()
      }
    }
    function release(event: PointerEvent) {
      if (session && matchesDragPointerEnd(session, event)) {
        if (frame !== undefined) {
          cancelAnimationFrame(frame)
        }
        pointer = event
        draw()
      }
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', release, true)
    list.addEventListener('scroll', scheduleDraw)
    return () => {
      if (frame !== undefined) {
        cancelAnimationFrame(frame)
      }
      marked?.removeAttribute('data-bot-folder-drop')
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', release, true)
      list.removeEventListener('scroll', scheduleDraw)
    }
  }, [id, listRef, folders, sessionRef])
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
  drag: FolderDrag,
  keys: readonly string[],
  canReorder: boolean,
  manual: boolean
): void {
  if (!list || !canReorder) {
    return
  }
  const target = targetAt(list, event, id, indexBotFolders(drag.layout.folders).byKey)
  if (!target) {
    return
  }
  saveFolderDrop(target, drag, keys, manual)
}

export function saveFolderDrop(
  target: Parameters<typeof planFolderDrop>[1],
  drag: FolderDrag,
  keys: readonly string[],
  manual: boolean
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
      relativeTo !== undefined &&
      folder !== undefined &&
      folderOf(layout, relativeTo) !== folder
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
