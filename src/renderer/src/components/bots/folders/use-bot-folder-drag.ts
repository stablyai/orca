import { useLayoutEffect, type RefObject } from 'react'
import {
  matchesDragPointerEnd,
  matchesDragPointerMove,
  type DragPointerSession
} from '@/components/sidebar/worktree-list/drag/drag-pointer-match'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { saveFolders } from './bot-folder-storage'
import { isBotPin, moveBotPin, stillDrops, type PinRelease } from '../sidebar/ordering/bot-pins'
import { dividerKey, isDividerKey, moveToFolder, type FolderLayout } from './bot-sidebar-folders'
import { applyFolderReorderDrop, manualDropBase, type DropOrder } from './bot-folder-reorder-drop'
import { planFolderDrop } from './bot-folder-drop-plan'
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

function targetAt(list: HTMLElement, point: PointerEvent, dragId: string, manual: boolean) {
  const el = document.elementFromPoint(point.clientX, point.clientY)
  const rootTarget = el?.closest<HTMLElement>(
    '[data-sidebar-section-header="bots"],[data-bot-no-folder]'
  )
  const folderDrag = dragId.startsWith('folder:')
  const dividerDrag = isDividerKey(dragId)
  const rootOnlyDrag = folderDrag || dividerDrag
  if (rootTarget && !rootOnlyDrag) {
    return { element: rootTarget, folder: null }
  }
  const pinned = isBotPin(dragId)
  // A pin passes a pinned folder whole, as a dragged folder or divider passes any.
  const whole = rootOnlyDrag || pinned
  const element = el?.closest<HTMLElement>(
    whole
      ? '[data-bot-folder],[data-bot-parent-folder],[data-bot-sidebar-entry],[data-bot-divider]'
      : '[data-bot-folder],[data-bot-sidebar-entry],[data-bot-divider]'
  )
  if (!element || !list.contains(element)) {
    return null
  }
  const divider = element.dataset.botDivider
  if (divider) {
    const relativeTo = dividerKey(divider)
    if (relativeTo === dragId || pinned || !manual) {
      return null
    }
    const rect = element.getBoundingClientRect()
    const after = (point.clientY - rect.top) / rect.height > 0.5
    return { element, relativeTo, after }
  }
  const folder = element.dataset.botFolder
  const header = folder ? element.querySelector<HTMLElement>('[data-bot-folder-header]') : null
  const rect = (header ?? element).getBoundingClientRect()
  const fraction = (point.clientY - rect.top) / rect.height
  const center = fraction >= 0.25 && fraction <= 0.75
  const parent = element.closest<HTMLElement>('[data-bot-parent-folder]')?.dataset.botParentFolder
  const source =
    whole && (center || parent) && list.querySelector(`[data-bot-row="${CSS.escape(dragId)}"]`)
  const after = source
    ? Boolean(source.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING)
    : fraction > 0.5
  const targetFolder = folder ?? parent
  if (targetFolder && (whole || folder)) {
    const relativeTo = `folder:${targetFolder}`
    // The members of a pin's own folder are no place for it.
    const row =
      !rootOnlyDrag && parent && source && source.querySelector('[data-bot-sidebar-entry]')
    if (relativeTo === dragId || (row && row.getAttribute('data-bot-filed-in') === parent)) {
      return null
    }
    const beside = isBotPin(relativeTo) === pinned
    const files = !manual || center || fraction > 1 || (!beside && !pinned)
    if (!rootOnlyDrag && folder && files) {
      return { element, folder: targetFolder }
    }
    if (!beside) {
      return null
    }
    // Crossing a folder moves past its expanded members too.
    const key = CSS.escape(targetFolder)
    const rows = list.querySelectorAll<HTMLElement>(
      `[data-bot-folder="${key}"],[data-bot-parent-folder="${key}"]`
    )
    const end = rows[after ? rows.length - 1 : 0] ?? element
    if (!after) {
      return { element: end, relativeTo, after }
    }
    // Overscan can mount the folder's end beyond the visible edge.
    const last = list.lastElementChild
    const tray =
      last instanceof HTMLElement && last.hasAttribute('data-bot-no-folder') ? last : null
    const edge = tray ? tray.getBoundingClientRect().top : list.getBoundingClientRect().bottom
    const hidden = end.getBoundingClientRect().bottom > edge
    return { element: hidden ? (tray ?? list) : end, relativeTo, after }
  }
  const relativeTo = element.dataset.botSidebarEntry
  if (!relativeTo || relativeTo === dragId || isBotPin(relativeTo) !== pinned) {
    return null
  }
  if (!manual) {
    if (!parent) {
      return null
    }
    const header = list.querySelector<HTMLElement>(`[data-bot-folder="${CSS.escape(parent)}"]`)
    return { element: header ?? element, folder: parent }
  }
  return { element, relativeTo, after }
}

export function useBotFolderDrag(
  listRef: RefObject<HTMLDivElement | null>,
  id: string | null,
  sessionRef: RefObject<DragPointerSession | null>,
  manual: boolean
) {
  useLayoutEffect(() => {
    const list = listRef.current
    const session = sessionRef.current
    if (!list || !id || !session) {
      return
    }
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
      const target = targetAt(list, pointer, id, manual)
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
  }, [id, listRef, manual, sessionRef])
}

export function restoreFolderLayout(
  before: FolderLayout,
  after: FolderLayout
): () => Promise<boolean> {
  const afterSignature = JSON.stringify(after)
  return async () => {
    let skipped = false
    const saved = await saveFolders((current) => {
      if (JSON.stringify(current) !== afterSignature) {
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
  const folders = partial ? layout.folders.map(({ id }) => `folder:${id}`) : []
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
  if (!list) {
    return
  }
  const target = targetAt(list, event, id, canReorder)
  if (!target) {
    return
  }
  if (target.relativeTo && isBotPin(id)) {
    const rest = pins.filter((key) => key !== id)
    moveBotPin(pins, id, rest.indexOf(target.relativeTo) + Number(target.after))
    return
  }
  if (!drag) {
    return
  }
  if (isDividerKey(id)) {
    const { relativeTo, after } = target
    if (relativeTo && after !== undefined) {
      void saveFolders((layout) => {
        if (isBotPin(relativeTo)) {
          return layout
        }
        return moveToFolder(layout, [id], { folder: null, relativeTo, after }, drag.order)
      })
    }
    return
  }
  if (id.startsWith('folder:')) {
    const { relativeTo, after } = target
    if (relativeTo && after !== undefined) {
      const sortGuard = captureBotSortSwitchGuard()
      let switched = false
      let beforeLayout: FolderLayout | null = null
      let afterLayout: FolderLayout | null = null
      void saveFolders((layout) => {
        if (isBotPin(id) || isBotPin(relativeTo)) {
          return layout
        }
        const result = applyFolderReorderDrop(layout, id, relativeTo, after, {
          manual,
          ...dropOrder(drag)
        })
        switched = result.switchesToManual
        beforeLayout = layout
        afterLayout = result.layout
        return result.layout
      }).then(
        (saved) => {
          const canSwitch = sortGuard.shouldSwitch()
          sortGuard.release()
          if (saved && switched && canSwitch && beforeLayout && afterLayout) {
            switchBotSortToManualAfterDrop({
              onRestore: restoreFolderLayout(beforeLayout, afterLayout)
            })
          }
        },
        () => sortGuard.release()
      )
    }
    return
  }
  if (target.relativeTo && keys.includes(target.relativeTo)) {
    return
  }
  saveFolderDrop(target, drag, keys, manual)
}

export function saveFolderDrop(
  target: Parameters<typeof planFolderDrop>[1],
  drag: FolderDrag,
  keys: readonly string[],
  manual: boolean,
  release: PinRelease = { target, keys, grabbedId: keys[0]!, direct: true }
): void {
  const sortGuard = captureBotSortSwitchGuard()
  let switchesToManual = false
  let beforeLayout: FolderLayout | null = null
  let afterLayout: FolderLayout | null = null
  void saveFolders((layout) => {
    if (!stillDrops(release, { target, keys })) {
      return layout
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
        drag.clearSelection()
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
