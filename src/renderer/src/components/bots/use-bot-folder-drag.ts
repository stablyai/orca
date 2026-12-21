import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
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
import type { BotSidebarSelectionEntry as Entry } from './use-bot-sidebar-selection'
import {
  applyBotDragLiftToRows,
  BOT_DROP_GAP_ROW_ID,
  computeInitialBotDropGap,
  resolveBotFolderDropTargetAt as targetAt,
  sameBotDropGap,
  type BotDropGapRow,
  type BotFolderDropGap
} from './bot-folder-drag-lift'

export {
  applyBotDragLiftToRows,
  BOT_DROP_GAP_ROW_ID,
  computeInitialBotDropGap,
  type BotDropGapRow,
  type BotFolderDropGap
}

export type FolderDrag = {
  layout: FolderLayout
  savedEntries: readonly Entry[]
  visibleEntries: readonly Entry[]
  selectedEntries: readonly Entry[]
  clearSelection: () => void
}

export function useBotFolderDrag(
  listRef: RefObject<HTMLDivElement | null>,
  id: string | null,
  sessionRef: RefObject<DragPointerSession | null>,
  manual: boolean,
  options?: {
    outsideWindow: boolean
    initialGap: BotFolderDropGap | null
  }
): BotFolderDropGap | null {
  const [dropGap, setDropGap] = useState<BotFolderDropGap | null>(null)
  const outsideWindow = options?.outsideWindow ?? false
  const initialGap = options?.initialGap ?? null
  const initialGapRef = useRef(initialGap)
  const outsideWindowRef = useRef(outsideWindow)
  useLayoutEffect(() => {
    initialGapRef.current = initialGap
    outsideWindowRef.current = outsideWindow
  }, [initialGap, outsideWindow])

  useLayoutEffect(() => {
    const list = listRef.current
    const session = sessionRef.current
    if (!list || !id || !session) {
      setDropGap(null)
      return
    }
    const isFolderDrag = id.startsWith('folder:')
    if (!isFolderDrag) {
      setDropGap(outsideWindowRef.current ? null : initialGapRef.current)
    } else {
      setDropGap(null)
    }
    let marked: HTMLElement | undefined
    let pointer: PointerEvent | null = null
    let frame: number | undefined
    function updateGap(next: BotFolderDropGap | null) {
      setDropGap((prev) => (sameBotDropGap(prev, next) ? prev : next))
    }
    function clearMarked() {
      marked?.removeAttribute('data-bot-folder-drop')
      marked = undefined
    }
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
      if (!isFolderDrag && outsideWindowRef.current) {
        clearMarked()
        updateGap(null)
        return
      }
      const target = targetAt(list, pointer, id, manual)
      if (!isFolderDrag) {
        if (!target) {
          clearMarked()
          updateGap(null)
          return
        }
        if ('isGap' in target && target.isGap) {
          clearMarked()
          return
        }
        if (target.after === undefined) {
          updateGap(null)
          if (marked && marked === target.element && marked.dataset.botFolderDrop === 'inside') {
            return
          }
          clearMarked()
          marked = target.element
          target.element.dataset.botFolderDrop = 'inside'
          return
        }
        clearMarked()
        const folder = target.relativeTo?.startsWith('folder:')
          ? null
          : (target.element.closest<HTMLElement>('[data-bot-parent-folder]')?.dataset
              .botParentFolder ?? null)
        updateGap({ folder, relativeTo: target.relativeTo, after: target.after })
        return
      }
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
      clearMarked()
      setDropGap(null)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', release, true)
      list.removeEventListener('scroll', scheduleDraw)
    }
  }, [id, listRef, manual, sessionRef])

  return id && !id.startsWith('folder:') && !outsideWindow ? dropGap : null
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
