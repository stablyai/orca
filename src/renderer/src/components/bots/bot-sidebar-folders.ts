import { translate } from '@/i18n/i18n'
import { sanitizeRepoIcon, type RepoIcon } from '../../../../shared/repository/appearance/repo-icon'
import { normalizeRepoBadgeColor } from '../../../../shared/repository/appearance/repo-badge-color'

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
export type FolderLayout = { folders: BotFolder[]; loose: string[] }
type FolderPlacement = { folder: string | null; relativeTo?: string; after?: boolean }

export function folderNameKey(name: string): string {
  return name.trim().normalize('NFKC').toLowerCase()
}

export function readFolderLayout(raw: string | null): FolderLayout {
  if (!raw) {
    return { folders: [], loose: [] }
  }
  const value: FolderLayout = JSON.parse(raw)
  const claimed = new Set<string>()
  const ids = new Set<string>()
  const clean = (keys: string[]): string[] =>
    keys.filter((key) => {
      if (typeof key !== 'string' || !key || claimed.has(key)) {
        return false
      }
      claimed.add(key)
      return true
    })
  const folders = value.folders.map(({ id, name, icon, color, folded, keys }) => {
    if (typeof id !== 'string' || !id || ids.has(id) || typeof name !== 'string' || !name.trim()) {
      throw new Error(translate('bots.folders.invalid', 'Invalid bot folder'))
    }
    ids.add(id)
    return {
      id,
      name,
      icon: readIcon(icon),
      color: normalizeRepoBadgeColor(color) ?? undefined,
      folded: folded === true,
      keys: clean(keys)
    }
  })
  return { folders, loose: clean(value.loose ?? []) }
}

export function deleteBotFolder(layout: FolderLayout, id: string): FolderLayout {
  return { ...layout, folders: layout.folders.filter((folder) => folder.id !== id) }
}

// Only explicit moves remove keys. A missing entry may be filtered or on an offline host.
export function moveToFolder(
  layout: FolderLayout,
  keys: readonly string[],
  place: FolderPlacement,
  looseOrder: readonly string[] = []
): FolderLayout {
  const dest = place.folder === null ? null : layout.folders.find((f) => f.id === place.folder)
  if (dest === undefined || (!layout.folders.length && !layout.loose.length)) {
    return layout
  }
  // Another window may have moved the drop target while this edit waited for the lock.
  const anchor = place.relativeTo
  if (
    anchor &&
    (dest ? !dest.keys.includes(anchor) : layout.folders.some((f) => f.keys.includes(anchor)))
  ) {
    return layout
  }
  const existing = new Set(dest?.keys ?? [])
  const filed = new Set(layout.folders.flatMap((f) => f.keys))
  const moving = new Set(
    keys.filter(
      (key) => place.relativeTo !== undefined || (dest ? !existing.has(key) : filed.has(key))
    )
  )
  if (!moving.size || (place.relativeTo && moving.has(place.relativeTo))) {
    return layout
  }
  const remove = (items: string[]): string[] => items.filter((k) => !moving.has(k))
  // Removing membership alone must not switch future top-level drags from host to device order.
  if (!dest && !anchor && !layout.loose.length) {
    return {
      ...layout,
      folders: layout.folders.map((f) => ({ ...f, keys: remove(f.keys) }))
    }
  }
  // Include hidden rows on the first manual drag, but don't pin host order for a no-op.
  const known = new Set(layout.loose)
  const before = dest?.keys ?? [
    ...looseOrder.filter((k) => !known.has(k) && !filed.has(k)),
    ...layout.loose
  ]
  const next = remove(before)
  const index = anchor ? next.indexOf(anchor) : -1
  next.splice(index < 0 ? next.length : index + Number(!!place.after), 0, ...moving)
  if (before.length === next.length && before.every((key, i) => key === next[i])) {
    return layout
  }
  return {
    loose: dest ? remove(layout.loose) : next,
    folders: layout.folders.map((f) => ({
      ...f,
      keys: dest === f ? next : remove(f.keys)
    }))
  }
}

export function reorderFolder(
  layout: FolderLayout,
  id: string,
  target: string,
  after: boolean
): FolderLayout {
  const folders = layout.folders.slice()
  const from = folders.findIndex((f) => f.id === id)
  const to = folders.findIndex((f) => f.id === target)
  if (from === -1 || to === -1 || from === to) {
    return layout
  }
  const index = to - Number(from < to) + Number(after)
  if (from === index) {
    return layout
  }
  folders.splice(index, 0, ...folders.splice(from, 1))
  return { ...layout, folders }
}

export type FolderRow<T> = { kind: 'folder'; id: string; folder: BotFolder; members: T[] }
export function arrangeFolders<T extends { id: string }>(
  entries: readonly T[],
  layout: FolderLayout,
  manual: boolean
) {
  const byKey = new Map<string, BotFolder>()
  const buckets = new Map<string, T[]>()
  for (const folder of layout.folders) {
    buckets.set(folder.id, [])
    for (const key of folder.keys) {
      byKey.set(key, folder)
    }
  }
  const loose: T[] = []
  for (const entry of entries) {
    const folder = byKey.get(entry.id)
    if (folder) {
      buckets.get(folder.id)?.push(entry)
    } else {
      loose.push(entry)
    }
  }
  function ordered(items: T[], keys: string[]): T[] {
    if (!manual || !keys.length) {
      return items
    }
    const positions = new Map(keys.map((key, i) => [key, i]))
    return items.sort((a, b) => (positions.get(a.id) ?? -1) - (positions.get(b.id) ?? -1))
  }
  const visible: T[] = []
  const all: T[] = []
  const rows: (T | FolderRow<T>)[] = []
  for (const folder of layout.folders) {
    const members = ordered(buckets.get(folder.id) ?? [], folder.keys)
    all.push(...members)
    rows.push({ kind: 'folder', id: `folder:${folder.id}`, folder, members })
    if (!folder.folded) {
      visible.push(...members)
      rows.push(...members)
    }
  }
  const ungrouped = ordered(loose, layout.loose)
  rows.push(...ungrouped)
  visible.push(...ungrouped)
  all.push(...ungrouped)
  return { rows, visible, all, byKey }
}
