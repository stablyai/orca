import type { TabFolder } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { DropIndicator } from '../strip/drop-indicator'
import type { TabBarItem } from '../model/tab-bar-item-model'
import type { HoveredTabInsertion } from '../../tab-group/drag/tab-insertion'
import { resolveTabIndicatorEdges } from '../../tab-group/drag/tab-insertion'

/** Tabs the strip leaves out: a collapsed folder's, except the active one. Pinned tabs have no folder. */
export function collapsedFolderTabIds(
  folders: readonly TabFolder[] | undefined,
  activeId: string | null
): ReadonlySet<string> {
  return new Set(
    folders?.flatMap((folder) =>
      folder.collapsed ? folder.tabIds.filter((tabId) => tabId !== activeId) : []
    )
  )
}

/** Where a folder's label sits: before the first shown tab from the folder's run on, else last (null). */
export function placeTabFolderLabels(
  orderedIds: readonly string[],
  folders: readonly TabFolder[],
  hidden: ReadonlySet<string>
): { folder: TabFolder; beforeId: string | null }[] {
  const folderOf = new Map(
    folders.flatMap((folder) => folder.tabIds.map((tabId) => [tabId, folder] as const))
  )
  const placed = new Map<TabFolder, string | null>()
  let waiting: TabFolder[] = []
  for (const tabId of orderedIds) {
    const folder = folderOf.get(tabId)
    if (folder && !placed.has(folder)) {
      placed.set(folder, null)
      waiting.push(folder)
    }
    if (!hidden.has(tabId)) {
      for (const label of waiting) {
        placed.set(label, tabId)
      }
      waiting = []
    }
  }
  return [...placed].map(([folder, beforeId]) => ({ folder, beforeId }))
}

const LABEL_DROP_PREFIX = 'tab-folder:'

/** Names a folder's edge, not a tab, in a `HoveredTabInsertion`. */
export function tabFolderDropId(folderId: string): string {
  return `${LABEL_DROP_PREFIX}${folderId}`
}

/**
 * Drop bars for a strip with folder labels. The end of one tab and the start of the next are
 * different places when a label sits between them, so the bar stays on the hovered tab there.
 */
export function buildFolderedDropIndicators(
  items: readonly TabBarItem[],
  labels: readonly { folder: TabFolder; beforeItemId: string | null }[],
  insertion: HoveredTabInsertion | null
): Map<string, DropIndicator> {
  if (!insertion) {
    return new Map()
  }
  if (insertion.visibleTabId.startsWith(LABEL_DROP_PREFIX)) {
    const label = labels.find(({ folder }) => tabFolderDropId(folder.id) === insertion.visibleTabId)
    if (!label) {
      return new Map()
    }
    const lastShown =
      insertion.side === 'right'
        ? items.findLast((item) => label.folder.tabIds.includes(item.unifiedTabId))
        : undefined
    return new Map([[lastShown?.id ?? insertion.visibleTabId, insertion.side]])
  }
  if (insertion.side === 'right') {
    const next = items[items.findIndex((item) => item.id === insertion.visibleTabId) + 1]
    if (labels.some((label) => label.beforeItemId === (next?.id ?? null))) {
      return new Map([[insertion.visibleTabId, 'right']])
    }
  }
  return new Map(
    resolveTabIndicatorEdges(
      items.map((item) => item.id),
      insertion
    ).map((edge) => [edge.visibleTabId, edge.side])
  )
}

/** A stable color for a folder, picked from the tab color palette by its id. */
export function tabFolderColor(folderId: string, palette: readonly string[]): string {
  let hash = 0
  for (let index = 0; index < folderId.length; index++) {
    hash = (hash * 31 + folderId.charCodeAt(index)) >>> 0
  }
  return palette[hash % palette.length]!
}

/**
 * A tab's title as its folder's list shows it: without a leading copy of the folder's name
 * (`[name] `, `name: `, `name · `, `name - `, `name `), which the label already shows.
 */
export function withoutTabFolderPrefix(title: string, folderName: string | null): string {
  const name = folderName?.trim()
  if (!name) {
    return title
  }
  const head = title.trimStart()
  const lower = head.toLowerCase()
  const wanted = name.toLowerCase()
  let rest: string | null = null
  if (lower.startsWith(`[${wanted}]`)) {
    rest = head.slice(wanted.length + 2)
  } else if (lower.startsWith(wanted) && /^[\s:·\-–—]/.test(head.slice(wanted.length))) {
    rest = head.slice(wanted.length)
  }
  const shown = rest?.replace(/^[\s:·\-–—]+/, '')
  return shown ? shown : title
}
