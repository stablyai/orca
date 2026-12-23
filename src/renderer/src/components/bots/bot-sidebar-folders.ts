import { translate } from '@/i18n/i18n'
import { sanitizeRepoIcon, type RepoIcon } from '../../../../shared/repository/appearance/repo-icon'
import { normalizeRepoBadgeColor } from '../../../../shared/repository/appearance/repo-badge-color'
import {
  botFolderId,
  botFolderKey,
  indexBotFolders,
  isBotFolderKey,
  sanitizeBotFolderMembership
} from '../../../../shared/bots/bot-folder-tree'
import { readFolderSlots, rootOrder, unplacedRootKeys } from './bot-folder-ops'

export { botFolderPath, indexBotFolders } from '../../../../shared/bots/bot-folder-tree'
export {
  applyFolderReorderDrop,
  createBotFolder,
  deleteBotFolder,
  moveToFolder,
  reorderFolder,
  snapshotVisibleOrder,
  unfoldFolderPath
} from './bot-folder-ops'

export type FolderIcon = string | Exclude<RepoIcon, { type: 'lucide' }>

function readIcon(raw: unknown): FolderIcon {
  if (typeof raw === 'string') {
    return raw
  }
  const icon = sanitizeRepoIcon(raw)
  if (!icon || (icon.type === 'image' && icon.source !== 'upload')) {
    return 'Layers'
  }
  return icon.type === 'lucide' ? icon.name : icon
}

export type BotFolder = {
  id: string
  name: string
  icon: FolderIcon
  color?: string
  folded: boolean
  keys: string[]
}
// loose stores the manual order starting at the first ungrouped entry. Older writers retain unknown row keys.
export type FolderLayout = { folders: BotFolder[]; loose: string[] }
export type FolderPlacement = { folder: string | null; relativeTo?: string; after?: boolean }

export function folderNameKey(name: string): string {
  return name.trim().normalize('NFKC').toLowerCase()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function readFolderLayout(raw: string | null): FolderLayout {
  if (!raw) {
    return { folders: [], loose: [] }
  }
  const value: unknown = JSON.parse(raw)
  const invalid = () => new Error(translate('bots.folders.invalid', 'Invalid bot folder'))
  if (!isRecord(value) || !Array.isArray(value.folders)) {
    throw invalid()
  }
  const ids = new Set<string>()
  const candidates = value.folders.map((item: unknown): BotFolder => {
    if (!isRecord(item)) {
      throw invalid()
    }
    const { id, name, icon, color, folded, keys } = item
    if (typeof id !== 'string' || !id || ids.has(id) || typeof name !== 'string' || !name.trim()) {
      throw invalid()
    }
    ids.add(id)
    return {
      id,
      name,
      icon: readIcon(icon),
      color: normalizeRepoBadgeColor(color) ?? undefined,
      folded: folded === true,
      keys: Array.isArray(keys)
        ? keys.filter((key): key is string => typeof key === 'string' && key.length > 0)
        : []
    }
  })
  const { folders, claimed } = sanitizeBotFolderMembership(candidates)
  const roots = folders.filter((folder) => !claimed.has(botFolderKey(folder.id)))
  const loose = (Array.isArray(value.loose) ? value.loose : []).filter((key): key is string => {
    if (typeof key !== 'string' || !key || claimed.has(key)) {
      return false
    }
    const folderId = botFolderId(key)
    if (folderId !== undefined && !ids.has(folderId)) {
      return false
    }
    claimed.add(key)
    return true
  })
  return { folders, loose: readFolderSlots(roots, loose) }
}

export function listBotFolders(layout: FolderLayout) {
  const { byId, roots } = indexBotFolders(layout.folders)
  const stack = roots.toReversed().map((folder) => ({ folder, depth: 0 }))
  const ordered: typeof stack = []
  while (stack.length) {
    const current = stack.pop()!
    ordered.push(current)
    for (const key of current.folder.keys.toReversed()) {
      const child = byId.get(botFolderId(key) ?? '')
      if (child) {
        stack.push({ folder: child, depth: current.depth + 1 })
      }
    }
  }
  return ordered
}

export type FolderRow<T> = {
  kind: 'folder'
  id: string
  folder: BotFolder
  members: T[]
  depth: number
  siblings: readonly string[]
  hasChildren: boolean
}

type Visit<T> =
  | { id: string; depth: number; shown: boolean; siblings: readonly string[] }
  | { row: FolderRow<T>; start: number }

export function arrangeFolders<T extends { id: string }>(
  entries: readonly T[],
  layout: FolderLayout,
  manual: boolean
) {
  const { byId, byKey, roots } = indexBotFolders(layout.folders)
  const byEntryId = new Map(entries.map((entry) => [entry.id, entry]))
  const buckets = new Map<string, string[]>()
  const loose: string[] = []
  for (const entry of entries) {
    const parent = byKey.get(entry.id)
    if (!parent) {
      loose.push(entry.id)
      continue
    }
    const bucket = buckets.get(parent.id)
    if (bucket) {
      bucket.push(entry.id)
    } else {
      buckets.set(parent.id, [entry.id])
    }
  }
  const rootFolderKeys = roots.map((folder) => botFolderKey(folder.id))
  const rootIds = manual
    ? rootOrder(layout, roots, unplacedRootKeys(layout, byKey, loose)).filter(
        (key) => isBotFolderKey(key) || byEntryId.has(key)
      )
    : [...rootFolderKeys, ...loose]
  const rootSiblings = manual ? rootIds : rootFolderKeys
  const stack: Visit<T>[] = rootIds.toReversed().map((id) => ({
    id,
    depth: 0,
    shown: true,
    siblings: rootSiblings
  }))
  const visible: T[] = []
  const all: T[] = []
  const rows: (T | FolderRow<T>)[] = []
  const depthById = new Map<string, number>()
  while (stack.length) {
    const visit = stack.pop()!
    if ('row' in visit) {
      visit.row.members = all.slice(visit.start)
      continue
    }
    const { id, depth, shown, siblings } = visit
    if (shown) {
      depthById.set(id, depth)
    }
    const folder = byId.get(botFolderId(id) ?? '')
    if (!folder) {
      const entry = byEntryId.get(id)
      if (entry) {
        all.push(entry)
        if (shown) {
          rows.push(entry)
          visible.push(entry)
        }
      }
      continue
    }
    const children = folder.keys.filter(isBotFolderKey)
    const order = manual
      ? folder.keys.filter((key) => isBotFolderKey(key) || byEntryId.has(key))
      : [...children, ...(buckets.get(folder.id) ?? [])]
    if (shown) {
      const row: FolderRow<T> = {
        kind: 'folder',
        id,
        folder,
        members: [],
        depth,
        siblings,
        hasChildren: children.length > 0
      }
      rows.push(row)
      stack.push({ row, start: all.length })
    }
    for (const child of order.toReversed()) {
      stack.push({
        id: child,
        depth: depth + 1,
        shown: shown && !folder.folded,
        siblings: manual ? order : children
      })
    }
  }
  return { rows, visible, all, byKey, rootIds, depthById }
}
