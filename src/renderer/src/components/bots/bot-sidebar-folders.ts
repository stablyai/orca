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

export {
  botFolderPath,
  indexBotFolders,
  isBotFolderKey as isFolderKey
} from '../../../../shared/bots/bot-folder-tree'
export {
  createBotFolder,
  deleteBotFolder,
  moveToFolder,
  reorderFolder,
  rootOrder,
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

const storedLinkNamespace = '\u0000orca.botSidebarFolders.'
/** Legacy desktop can keep these keys, but its mobile mirror rejects keys longer than 256. */
const storedChildPrefix = `${storedLinkNamespace}v2:`.padEnd(257, '.')

export function folderNameKey(name: string): string {
  return name.trim().normalize('NFKC').toLowerCase()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function readFolderLayout(raw: string | null): FolderLayout {
  return decodeFolderLayout(raw).layout
}

export function decodeFolderLayout(raw: string | null): {
  layout: FolderLayout
  hasInlineLinks: boolean
} {
  if (!raw) {
    return { layout: { folders: [], loose: [] }, hasInlineLinks: false }
  }
  const value: unknown = JSON.parse(raw)
  const invalid = () => new Error(translate('bots.folders.invalid', 'Invalid bot folder'))
  if (!isRecord(value) || !Array.isArray(value.folders)) {
    throw invalid()
  }
  const ids = new Set<string>()
  let hasInlineLinks = false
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
        ? keys.flatMap((key: unknown) => {
            if (typeof key !== 'string' || !key) {
              return []
            }
            if (key.startsWith(storedLinkNamespace)) {
              const childId = key.startsWith(storedChildPrefix)
                ? key.slice(storedChildPrefix.length)
                : ''
              return childId ? [botFolderKey(childId)] : []
            }
            hasInlineLinks ||= isBotFolderKey(key)
            return [key]
          })
        : []
    }
  })
  const { folders, claimed } = sanitizeBotFolderMembership(candidates)
  const roots = folders.filter((folder) => !claimed.has(botFolderKey(folder.id)))
  const loose = (Array.isArray(value.loose) ? value.loose : []).filter((key): key is string => {
    if (
      typeof key !== 'string' ||
      !key ||
      claimed.has(key) ||
      key.startsWith(storedLinkNamespace)
    ) {
      return false
    }
    const folderId = botFolderId(key)
    if (folderId !== undefined && !ids.has(folderId)) {
      return false
    }
    claimed.add(key)
    return true
  })
  return { layout: { folders, loose: readFolderSlots(roots, loose) }, hasInlineLinks }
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

/**
 * Store the flat order and links together. Older clients keep unknown member keys when saving.
 */
export function serializeFolderLayout(layout: FolderLayout): string {
  if (!layout.folders.some((folder) => folder.keys.some(isBotFolderKey))) {
    return JSON.stringify(layout)
  }
  const trailing = new Set(layout.loose)
  const trailingSlots = new Map<string, string[]>()
  let slots: string[] | undefined
  const folders = listBotFolders(layout).map(({ folder, depth }) => {
    const key = botFolderKey(folder.id)
    if (depth === 0) {
      slots = trailing.has(key) ? [key] : undefined
      if (slots) {
        trailingSlots.set(key, slots)
      }
    } else {
      slots?.push(key)
    }
    return {
      ...folder,
      keys: folder.keys.map((member) => {
        const childId = botFolderId(member)
        return childId === undefined ? member : `${storedChildPrefix}${childId}`
      })
    }
  })
  const loose = layout.loose.flatMap((key) => trailingSlots.get(key) ?? key)
  return JSON.stringify({ folders, loose })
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
