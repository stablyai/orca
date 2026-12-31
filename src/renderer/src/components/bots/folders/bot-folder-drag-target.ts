import {
  botFolderId,
  botFolderKey,
  botFolderPath,
  isBotFolderKey
} from '#shared/bots/folders/bot-folder-tree'
import { planFolderDrop } from './bot-folder-drop-plan'
import { isBotPin } from '../sidebar/ordering/bot-pins'
import type { BotFolder, FolderLayout, FolderPlacement } from './bot-sidebar-folders'

type DragTarget = FolderPlacement & { element: HTMLElement }

export function botFolderDragTargetAt(
  list: HTMLElement,
  point: Pick<PointerEvent, 'clientX' | 'clientY'>,
  dragId: string,
  byKey: ReadonlyMap<string, BotFolder>
): DragTarget | null {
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
  const header = folder ? element.querySelector<HTMLElement>('[data-bot-folder-header]') : null
  const rect = (header ?? element).getBoundingClientRect()
  const fraction = (point.clientY - rect.top) / Math.max(1, rect.height)
  const onFolder = (fraction >= 0.25 && fraction <= 0.75) || fraction > 1
  const pinned = isBotPin(dragId)
  const pinEdge = pinned && folder && !onFolder && isBotPin(key)
  if (!pinEdge && ancestors.some((ancestor) => botFolderKey(ancestor.id) === dragId)) {
    return null
  }
  const folderDrag = isBotFolderKey(dragId)
  const sourceParents = botFolderPath(byKey, dragId)
  const source = list.querySelector(`[data-bot-row="${CSS.escape(dragId)}"]`)
  const passesAfter = source
    ? Boolean(source.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING)
    : fraction > 0.5
  if (pinned) {
    if (folder && onFolder && !folderDrag) {
      return { element, folder }
    }
    const pin = isBotPin(key) ? key : ancestors.map(({ id }) => botFolderKey(id)).find(isBotPin)
    if (
      !pin ||
      pin === dragId ||
      (!folder && !folderDrag && sourceParents.some(({ id }) => botFolderKey(id) === pin))
    ) {
      return null
    }
    const pinFolder = botFolderId(pin)
    const pinElement = list.querySelector<HTMLElement>(`[data-bot-row="${CSS.escape(pin)}"]`)
    const after = pin !== key || (pinFolder && onFolder) ? passesAfter : fraction > 0.5
    const indicator = after && pinFolder ? folderEnd(list, element, pinFolder, byKey) : pinElement
    return { element: indicator ?? element, folder: null, relativeTo: pin, after }
  }
  if (folder && (onFolder || isBotPin(key))) {
    return { element, folder }
  }
  if (isBotPin(key)) {
    return null
  }
  if (!folder && folderDrag) {
    if (ancestors.some(({ id }) => isBotPin(botFolderKey(id)))) {
      return null
    }
    const branch = ancestors.findLast((ancestor) => !sourceParents.includes(ancestor))
    if (branch) {
      const branchKey = botFolderKey(branch.id)
      const branchElement = list.querySelector<HTMLElement>(
        `[data-bot-folder="${CSS.escape(branch.id)}"]`
      )
      return {
        element: passesAfter
          ? folderEnd(list, element, branch.id, byKey)
          : (branchElement ?? element),
        folder: byKey.get(branchKey)?.id ?? null,
        relativeTo: branchKey,
        after: passesAfter
      }
    }
  }
  const after = fraction > 0.5
  const indicator = folder && after ? folderEnd(list, element, folder, byKey) : element
  return { element: indicator, folder: ancestors[0]?.id ?? null, relativeTo: key, after }
}

export function botFolderDropIndicator(
  list: HTMLElement,
  target: DragTarget,
  dragId: string,
  layout: FolderLayout,
  manual: boolean
): { element: HTMLElement; position: 'inside' | 'before' | 'after' } | null {
  const { after, relativeTo } = target
  if (after === undefined) {
    return { element: target.element, position: 'inside' }
  }
  if (
    manual ||
    isBotFolderKey(dragId) ||
    (relativeTo !== undefined && isBotPin(dragId) && isBotPin(relativeTo))
  ) {
    return { element: target.element, position: after ? 'after' : 'before' }
  }
  const { place } = planFolderDrop(layout, target, [dragId], manual)
  if (place.after !== undefined) {
    return { element: target.element, position: place.after ? 'after' : 'before' }
  }
  const element = list.querySelector<HTMLElement>(
    place.folder === null
      ? '[data-bot-no-folder]'
      : `[data-bot-folder="${CSS.escape(place.folder)}"]`
  )
  return element ? { element, position: 'inside' } : null
}

function folderEnd(
  list: HTMLElement,
  element: HTMLElement,
  folder: string,
  byKey: ReadonlyMap<string, BotFolder>
): HTMLElement {
  let indicator = element
  for (const row of list.querySelectorAll<HTMLElement>('[data-bot-parent-folder]')) {
    const parent = row.dataset.botParentFolder!
    const path = [parent, ...botFolderPath(byKey, botFolderKey(parent)).map(({ id }) => id)]
    const boundary = path.find((id) => id === folder || isBotPin(botFolderKey(id)))
    if (boundary === folder) {
      indicator = row
    }
  }
  const tray = list.querySelector<HTMLElement>(':scope > [data-bot-no-folder]')
  const edge = tray ? tray.getBoundingClientRect().top : list.getBoundingClientRect().bottom
  return indicator.getBoundingClientRect().bottom > edge ? (tray ?? list) : indicator
}
