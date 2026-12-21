import type { BotFolder } from './bot-sidebar-folders'

export type BotFolderDropGap = {
  /** Folder receiving the drop (`null` = loose/root). */
  folder: string | null
  /** Remaining row the gap sits adjacent to, or omitted for an empty container/list. */
  relativeTo?: string
  /** True when the gap sits after `relativeTo`, false when before. */
  after?: boolean
}

export type BotDropGapRow = {
  kind: 'drop-gap'
  id: '__bot-drop-gap__'
  gap: BotFolderDropGap
  height: number
}

export const BOT_DROP_GAP_ROW_ID = '__bot-drop-gap__' as const

export function sameBotDropGap(a: BotFolderDropGap | null, b: BotFolderDropGap | null): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b) {
    return false
  }
  return a.folder === b.folder && a.relativeTo === b.relativeTo && a.after === b.after
}

/** Starting gap slot where the grabbed row stood after all lifted rows leave the list. */
export function computeInitialBotDropGap(
  rows: readonly { id: string; kind?: string }[],
  draggingId: string,
  liftedKeys: ReadonlySet<string>,
  folderByKey?: ReadonlyMap<string, BotFolder>
): BotFolderDropGap | null {
  const dragIndex = rows.findIndex((row) => row.id === draggingId)
  if (dragIndex === -1) {
    return null
  }
  const dragFolder = folderByKey?.get(draggingId)?.id ?? null
  const inSameContainer = (row: { id: string; kind?: string }): boolean =>
    dragFolder !== null
      ? row.kind !== 'folder' && folderByKey?.get(row.id)?.id === dragFolder
      : row.kind === 'folder' || !folderByKey?.has(row.id)

  for (let i = dragIndex + 1; i < rows.length; i += 1) {
    const candidate = rows[i]!
    if (!liftedKeys.has(candidate.id) && inSameContainer(candidate)) {
      return { folder: dragFolder, relativeTo: candidate.id, after: false }
    }
  }
  for (let i = dragIndex - 1; i >= 0; i -= 1) {
    const candidate = rows[i]!
    if (!liftedKeys.has(candidate.id) && inSameContainer(candidate)) {
      return { folder: dragFolder, relativeTo: candidate.id, after: true }
    }
  }
  return { folder: dragFolder }
}

/** Removes lifted rows from the list so it closes up, and inserts one gap where the group will land. */
export function applyBotDragLiftToRows<TRow extends { id: string; kind?: string }>(
  rows: readonly TRow[],
  liftedKeys: ReadonlySet<string>,
  gap: BotFolderDropGap | null,
  folderByKey: ReadonlyMap<string, BotFolder> | undefined,
  gapHeight: number
): (TRow | BotDropGapRow)[] {
  if (liftedKeys.size === 0) {
    return rows.slice()
  }
  const remaining = rows.filter((row) => !liftedKeys.has(row.id))
  if (!gap) {
    return remaining
  }
  let insertAt: number | null = null
  if (gap.relativeTo !== undefined) {
    const idx = remaining.findIndex((row) => row.id === gap.relativeTo)
    if (idx !== -1) {
      if (gap.after) {
        insertAt = idx + 1
        if (gap.relativeTo.startsWith('folder:')) {
          const folderId = gap.relativeTo.slice(7)
          while (
            insertAt < remaining.length &&
            remaining[insertAt]!.kind !== 'folder' &&
            folderByKey?.get(remaining[insertAt]!.id)?.id === folderId
          ) {
            insertAt += 1
          }
        }
      } else {
        insertAt = idx
      }
    }
  } else if (gap.folder !== null) {
    const folderIdx = remaining.findIndex((row) => row.id === `folder:${gap.folder}`)
    insertAt = folderIdx === -1 ? remaining.length : folderIdx + 1
  } else {
    insertAt = 0
  }
  if (insertAt === null) {
    return remaining
  }
  const gapRow: BotDropGapRow = {
    kind: 'drop-gap',
    id: BOT_DROP_GAP_ROW_ID,
    gap,
    height: Math.max(24, gapHeight)
  }
  const next: (TRow | BotDropGapRow)[] = remaining.slice()
  next.splice(insertAt, 0, gapRow)
  return next
}

export function resolveBotFolderDropTargetAt(
  list: HTMLElement,
  point: PointerEvent,
  dragId: string,
  manual: boolean
) {
  const el = document.elementFromPoint(point.clientX, point.clientY)
  const folderDrag = dragId.startsWith('folder:')
  if (!folderDrag) {
    const gapEl = el?.closest<HTMLElement>('[data-bot-drop-gap]')
    if (gapEl && list.contains(gapEl)) {
      const relativeTo = gapEl.dataset.botDropGapRelativeTo || undefined
      const folder = gapEl.dataset.botDropGapFolder || undefined
      const after =
        gapEl.dataset.botDropGapAfter === 'true'
          ? true
          : gapEl.dataset.botDropGapAfter === 'false'
            ? false
            : undefined
      return relativeTo !== undefined && after !== undefined
        ? { element: gapEl, folder, relativeTo, after, isGap: true as const }
        : { element: gapEl, folder: folder ?? null, isGap: true as const }
    }
  }
  const rootTarget = el?.closest<HTMLElement>(
    '[data-sidebar-section-header="bots"],[data-bot-no-folder]'
  )
  if (rootTarget && !folderDrag) {
    return { element: rootTarget, folder: null }
  }
  const element = el?.closest<HTMLElement>(
    folderDrag
      ? '[data-bot-folder],[data-bot-parent-folder],[data-bot-sidebar-entry]'
      : '[data-bot-folder],[data-bot-sidebar-entry]'
  )
  if (!element || !list.contains(element)) {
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
