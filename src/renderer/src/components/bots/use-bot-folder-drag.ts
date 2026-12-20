import { useLayoutEffect, type RefObject } from 'react'
import { saveFolders } from './bot-folder-storage'
import { moveToFolder, reorderFolder, type FolderLayout } from './bot-sidebar-folders'
import type {
  BotSidebarSelectionEntry as Entry,
  BotSidebarRowSelection
} from './use-bot-sidebar-selection'

export type FolderDrag = {
  layout: FolderLayout
  savedEntries: readonly Entry[]
  selection: (entry: Entry) => BotSidebarRowSelection
}

function targetAt(list: HTMLElement, point: { clientX: number; clientY: number }, dragId: string) {
  const el = document.elementFromPoint(point.clientX, point.clientY)
  const header = el?.closest<HTMLElement>('[data-sidebar-section-header="bots"]')
  const folderDrag = dragId.startsWith('folder:')
  if (header && !folderDrag) {
    return { element: header, folder: null }
  }
  const element = el?.closest<HTMLElement>('[data-bot-folder],[data-bot-sidebar-entry]')
  if (!element || !list.contains(element)) {
    return null
  }
  const folder = element.dataset.botFolder
  if (folder) {
    return { element, folder }
  }
  const relativeTo = element.dataset.botSidebarEntry
  if (!relativeTo || relativeTo === dragId || folderDrag) {
    return null
  }
  const rect = element.getBoundingClientRect()
  return { element, relativeTo, after: point.clientY > rect.top + rect.height / 2 }
}

export function useBotFolderDrag(listRef: RefObject<HTMLDivElement | null>, id: string | null) {
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list || !id) {
      return
    }
    let marked: HTMLElement | undefined
    let pointer: PointerEvent | null = null
    function draw() {
      if (!list || !id || !pointer) {
        return
      }
      const target = targetAt(list, pointer, id)
      marked?.removeAttribute('data-bot-folder-drop')
      marked = target?.element
      if (target) {
        target.element.dataset.botFolderDrop = target.relativeTo
          ? target.after
            ? 'after'
            : 'before'
          : 'inside'
      }
    }
    function move(event: PointerEvent) {
      pointer = event
      draw()
    }
    window.addEventListener('pointermove', move)
    list.addEventListener('scroll', draw)
    return () => {
      marked?.removeAttribute('data-bot-folder-drop')
      window.removeEventListener('pointermove', move)
      list.removeEventListener('scroll', draw)
    }
  }, [id, listRef])
}

export function dropInBotFolders(
  event: PointerEvent,
  id: string,
  list: HTMLElement | null,
  drag: FolderDrag,
  entries: readonly Entry[]
): void {
  if (!list) {
    return
  }
  const target = targetAt(list, event, id)
  if (!target) {
    return
  }
  if (id.startsWith('folder:')) {
    const to = target.folder
    if (to) {
      void saveFolders((layout) => reorderFolder(layout, id.slice(7), to))
    }
    return
  }
  const entry = entries.find((e) => e.id === id)
  if (!entry) {
    return
  }
  const selection = drag.selection(entry)
  const keys = selection.isMultiSelected
    ? entries.filter((e) => drag.selection(e).isMultiSelected).map((e) => e.id)
    : [id]
  const { relativeTo, after } = target
  if (relativeTo && keys.includes(relativeTo)) {
    return
  }
  const folder =
    target.folder ??
    drag.layout.folders.find((f) => relativeTo && f.keys.includes(relativeTo))?.id ??
    null
  void saveFolders((layout) =>
    moveToFolder(
      layout,
      keys,
      { folder, relativeTo, after },
      drag.savedEntries.map((e) => e.id)
    )
  ).then((saved) => {
    if (saved) {
      selection.onClearSelection()
    }
  })
}
