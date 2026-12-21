import { useLayoutEffect, type RefObject } from 'react'
import {
  matchesDragPointerEnd,
  matchesDragPointerMove,
  type DragPointerSession
} from '@/components/sidebar/worktree-list/drag/drag-pointer-match'
import { saveFolders } from './bot-folder-storage'
import {
  applyFolderReorderDrop,
  moveToFolder,
  snapshotVisibleOrder,
  type FolderLayout
} from './bot-sidebar-folders'
import { captureBotSortSwitchGuard, switchBotSortToManualAfterDrop } from './bot-manual-sort-switch'
import { PINNED_BOTS_BUCKET } from './bot-sidebar-pinned-bucket'
import type { BotSidebarSelectionEntry as Entry } from './use-bot-sidebar-selection'

export type FolderDrag = {
  layout: FolderLayout
  savedEntries: readonly Entry[]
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
  if (rootTarget && !folderDrag) {
    return { element: rootTarget, folder: null }
  }
  const element = el?.closest<HTMLElement>(
    folderDrag
      ? '[data-bot-folder],[data-bot-parent-folder],[data-bot-sidebar-entry]'
      : '[data-bot-folder],[data-bot-sidebar-entry]'
  )
  // Pinned rows sit outside folders and hold no place in the device order.
  if (
    !element ||
    !list.contains(element) ||
    element.dataset.projectGroupHeaderBucket === PINNED_BOTS_BUCKET
  ) {
    return null
  }
  const folder = element.dataset.botFolder
  const header = folder ? element.querySelector<HTMLElement>('[data-bot-folder-header]') : null
  const rect = (header ?? element).getBoundingClientRect()
  const fraction = (point.clientY - rect.top) / rect.height
  const center = fraction >= 0.25 && fraction <= 0.75
  const parent = element.closest<HTMLElement>('[data-bot-parent-folder]')?.dataset.botParentFolder
  const source =
    folderDrag &&
    (center || parent) &&
    list.querySelector(`[data-bot-folder="${CSS.escape(dragId.slice(7))}"]`)
  const after = source
    ? Boolean(source.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING)
    : fraction > 0.5
  const targetFolder = folder ?? parent
  if (targetFolder && (folderDrag || folder)) {
    const relativeTo = `folder:${targetFolder}`
    if (relativeTo === dragId) {
      return null
    }
    if (!folderDrag && (!manual || center || fraction > 1)) {
      return { element, folder: targetFolder }
    }
    // Crossing a folder moves past its expanded members too.
    const key = CSS.escape(targetFolder)
    const rows = list.querySelectorAll<HTMLElement>(
      `[data-bot-folder="${key}"],[data-bot-parent-folder="${key}"]`
    )
    return { element: rows[after ? rows.length - 1 : 0] ?? element, relativeTo, after }
  }
  const relativeTo = element.dataset.botSidebarEntry
  if (!relativeTo || relativeTo === dragId) {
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

function folderOf(layout: FolderLayout, key: string): string | null {
  return layout.folders.find((folder) => folder.keys.includes(key))?.id ?? null
}

function restoreFolderLayout(before: FolderLayout, after: FolderLayout): () => Promise<boolean> {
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

export function dropInBotFolders(
  event: PointerEvent,
  id: string,
  list: HTMLElement | null,
  drag: FolderDrag,
  keys: readonly string[],
  canReorder: boolean,
  manual: boolean
): void {
  if (!list) {
    return
  }
  const target = targetAt(list, event, id, canReorder)
  if (!target) {
    return
  }
  const savedIds = drag.savedEntries.map((e) => e.id)
  const visibleIds = drag.visibleEntries.map((e) => e.id)
  if (id.startsWith('folder:')) {
    const { relativeTo, after } = target
    if (relativeTo && after !== undefined) {
      const sortGuard = captureBotSortSwitchGuard()
      let switched = false
      let beforeLayout: FolderLayout | null = null
      let afterLayout: FolderLayout | null = null
      void saveFolders((layout) => {
        const result = applyFolderReorderDrop(layout, id, relativeTo, after, {
          manual,
          savedOrder: savedIds,
          visibleOrder: visibleIds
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
  const { relativeTo, after } = target
  if (relativeTo && keys.includes(relativeTo)) {
    return
  }
  const sortGuard = captureBotSortSwitchGuard()
  let switchesToManual = false
  let beforeLayout: FolderLayout | null = null
  let afterLayout: FolderLayout | null = null
  void saveFolders((layout) => {
    const destFolder =
      target.folder ??
      layout.folders.find((f) => relativeTo && f.keys.includes(relativeTo))?.id ??
      null
    // Moving agents into or out of a folder keeps the active sort; only same-container positional drops switch to Manual.
    const changesMembership = keys.some((key) => folderOf(layout, key) !== destFolder)
    switchesToManual =
      !manual && !changesMembership && relativeTo !== undefined && after !== undefined
    const base = switchesToManual ? snapshotVisibleOrder(layout, visibleIds) : layout
    const placement =
      !manual && changesMembership
        ? { folder: destFolder }
        : { folder: destFolder, relativeTo, after }
    const moved = moveToFolder(base, keys, placement, switchesToManual ? visibleIds : savedIds)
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
