import { translate } from '@/i18n/i18n'
import {
  botFolderMirrorOf,
  normalizeBotFolderMirror,
  type BotFolderMirror
} from '#shared/bots/folders/bot-folder-mirror'
import {
  sanitizeRepoIcon,
  type RepoIcon
} from '../../../../../shared/repository/appearance/repo-icon'
import { movingKeys } from './bot-folder-drop-plan'
import { normalizeRepoBadgeColor } from '../../../../../shared/repository/appearance/repo-badge-color'

export { folderNameKey } from '#shared/bots/folders/bot-folder-name-key'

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

export function readFolderLayout(raw: string | null): FolderLayout {
  if (!raw) {
    return { folders: [], loose: [] }
  }
  const value: FolderLayout = JSON.parse(raw)
  const claimed = new Set<string>()
  const ids = new Set<string>()
  const clean = (keys: string[], root = false): string[] =>
    keys.filter((key) => {
      if (typeof key !== 'string' || !key || claimed.has(key)) {
        return false
      }
      if (key.startsWith('folder:') && (!root || !ids.has(key.slice(7)))) {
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
  return withFolderSlots(folders, clean(value.loose ?? [], true))
}

export function deleteBotFolder(layout: FolderLayout, id: string): FolderLayout {
  return withFolderSlots(
    layout.folders.filter((f) => f.id !== id),
    layout.loose.filter((key) => key !== `folder:${id}`)
  )
}

export function isFolderKey(key: string): boolean {
  return key.startsWith('folder:')
}

// The folder list owns relative folder order, including after a reorder in an older client.
export function withFolderSlots(folders: BotFolder[], order: string[]): FolderLayout {
  const first = order.findIndex((key) => !isFolderKey(key))
  if (first === -1) {
    return { folders, loose: [] }
  }
  const suffix = order.slice(first)
  let index = folders.length - suffix.filter(isFolderKey).length
  const loose = suffix.map((key) => (isFolderKey(key) ? `folder:${folders[index++]!.id}` : key))
  return { folders, loose }
}

export function rootOrder(layout: FolderLayout, unplaced: readonly string[]): string[] {
  const leading = layout.folders.length - layout.loose.filter(isFolderKey).length
  return [
    ...layout.folders.slice(0, leading).map((folder) => `folder:${folder.id}`),
    ...unplaced,
    ...layout.loose
  ]
}

// Seed manual order from the current non-Manual display order before applying a positional drop.
export function snapshotVisibleOrder(
  layout: FolderLayout,
  visibleOrder: readonly string[]
): FolderLayout {
  const rank = new Map(visibleOrder.map((key, index) => [key, index]))
  const sortVisible = (keys: readonly string[]): string[] => {
    const visible: string[] = []
    const hidden: string[] = []
    for (const key of keys) {
      if (rank.has(key)) {
        visible.push(key)
      } else {
        hidden.push(key)
      }
    }
    visible.sort((left, right) => rank.get(left)! - rank.get(right)!)
    return [...visible, ...hidden]
  }
  const folders = layout.folders.map((folder) => ({
    ...folder,
    keys: sortVisible(folder.keys)
  }))
  const filed = new Set(folders.flatMap((folder) => folder.keys))
  const visibleLoose = visibleOrder.filter((key) => !filed.has(key))
  const hiddenLoose = layout.loose.filter(
    (key) => !isFolderKey(key) && !filed.has(key) && !rank.has(key)
  )
  return withFolderSlots(folders, [
    ...folders.map((folder) => `folder:${folder.id}`),
    ...visibleLoose,
    ...hiddenLoose
  ])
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
  const anchor = place.relativeTo
  const filed = new Set(layout.folders.flatMap((f) => f.keys))
  const moving = movingKeys(layout, keys, place)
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
  const unplaced = looseOrder.filter((k) => !known.has(k) && !filed.has(k))
  const before = dest?.keys ?? rootOrder(layout, unplaced)
  const next = remove(before)
  const index = anchor ? next.indexOf(anchor) : -1
  // A different window may have moved the anchor or deleted the dragged folder.
  if (
    (anchor && index === -1) ||
    keys.some((key) => key.startsWith('folder:') && !before.includes(key))
  ) {
    return layout
  }
  next.splice(anchor ? index + Number(!!place.after) : next.length, 0, ...moving)
  if (before.length === next.length && before.every((key, i) => key === next[i])) {
    return layout
  }
  const folders = layout.folders.map((f) => ({
    ...f,
    keys: dest === f ? next : remove(f.keys)
  }))
  if (dest) {
    const order = layout.loose.some(isFolderKey) ? [...unplaced, ...layout.loose] : layout.loose
    return withFolderSlots(folders, remove(order))
  }
  if (keys.some(isFolderKey)) {
    const byId = new Map(folders.map((folder) => [`folder:${folder.id}`, folder]))
    return withFolderSlots(
      next.filter(isFolderKey).map((key) => byId.get(key)!),
      next
    )
  }
  return withFolderSlots(folders, next)
}

export function reorderFolder(
  layout: FolderLayout,
  id: string,
  target: string,
  after: boolean,
  manualOrder?: readonly string[]
): FolderLayout {
  if (manualOrder && (layout.loose.length || !target.startsWith('folder:'))) {
    return moveToFolder(layout, [id], { folder: null, relativeTo: target, after }, manualOrder)
  }
  const folders = layout.folders.slice()
  const from = folders.findIndex((f) => `folder:${f.id}` === id)
  const to = folders.findIndex((f) => `folder:${f.id}` === target)
  if (from === -1 || to === -1 || from === to) {
    return layout
  }
  const index = to - Number(from < to) + Number(after)
  if (from === index) {
    return layout
  }
  folders.splice(index, 0, ...folders.splice(from, 1))
  return withFolderSlots(folders, layout.loose)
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
  const loose = new Map<string, T>()
  for (const entry of entries) {
    const folder = byKey.get(entry.id)
    if (folder) {
      buckets.get(folder.id)?.push(entry)
    } else {
      loose.set(entry.id, entry)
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
  const folders = new Map(layout.folders.map((f) => [`folder:${f.id}`, f]))
  const known = new Set(layout.loose)
  const order = manual
    ? rootOrder(
        layout,
        [...loose.keys()].filter((key) => !known.has(key))
      )
    : [...folders.keys(), ...loose.keys()]
  const rootIds = order.filter((id) => folders.has(id) || loose.has(id))
  for (const id of rootIds) {
    const folder = folders.get(id)
    if (!folder) {
      const entry = loose.get(id)
      if (entry) {
        rows.push(entry)
        visible.push(entry)
        all.push(entry)
      }
      continue
    }
    const members = ordered(buckets.get(folder.id) ?? [], folder.keys)
    all.push(...members)
    rows.push({ kind: 'folder', id, folder, members })
    if (!folder.folded) {
      visible.push(...members)
      rows.push(...members)
    }
  }
  return { rows, visible, all, byKey, rootIds }
}

function mirrorIcon(icon: BotFolderMirror['folders'][number]['icon']): FolderIcon {
  if (icon?.type === 'lucide') {
    return icon.name
  }
  return icon ?? 'Layers'
}

function keepsAppearance(current: BotFolder, incoming: BotFolderMirror['folders'][number]): boolean {
  const mirrored = botFolderMirrorOf({ folders: [current] }).folders[0]
  return (
    JSON.stringify(mirrored?.icon ?? null) === JSON.stringify(incoming.icon ?? null) &&
    mirrored?.color === incoming.color
  )
}

function appearanceFrom(
  current: BotFolder | undefined,
  incoming: BotFolderMirror['folders'][number]
): Pick<BotFolder, 'icon' | 'color'> {
  if (current && keepsAppearance(current, incoming)) {
    return { icon: current.icon, ...(current.color ? { color: current.color } : {}) }
  }
  const color = incoming.color
  return { icon: mirrorIcon(incoming.icon), ...(color ? { color } : {}) }
}

/** Adds folders this device does not have yet. Names and members already here stay. */
export function adoptOnlyNewFolders(layout: FolderLayout, raw: unknown): FolderLayout {
  const incoming = normalizeBotFolderMirror(raw)
  const known = new Set(layout.folders.map((folder) => folder.id))
  const added = incoming.folders.filter((folder) => !known.has(folder.id))
  if (added.length === 0) {
    return layout
  }
  const moving = new Set(added.flatMap((folder) => folder.keys))
  const folders: BotFolder[] = [
    ...added.map((folder) => ({
      id: folder.id,
      name: folder.name,
      folded: folder.folded,
      keys: folder.keys.slice(),
      icon: mirrorIcon(folder.icon),
      ...(folder.color ? { color: folder.color } : {})
    })),
    ...layout.folders.map((folder) => ({
      ...folder,
      keys: folder.keys.filter((key) => !moving.has(key))
    }))
  ]
  const loose = layout.loose.filter((key) => isFolderKey(key) || !moving.has(key))
  const next = withFolderSlots(folders, loose)
  return JSON.stringify(next) === JSON.stringify(layout) ? layout : next
}

/** Writes a phone's folder mirror into this device's layout. Folders the mirror never
 *  listed stay, so a phone that has not seen them cannot drop them. */
export function adoptBotFolderMirror(layout: FolderLayout, raw: unknown): FolderLayout {
  const incoming = normalizeBotFolderMirror(raw)
  const prior = new Map(layout.folders.map((folder) => [folder.id, folder]))
  const claimed = new Set(incoming.folders.flatMap((folder) => folder.keys))
  const seen = new Set<string>()
  const folders: BotFolder[] = incoming.folders.map((folder) => {
    seen.add(folder.id)
    const current = prior.get(folder.id)
    return {
      id: folder.id,
      name: folder.name,
      folded: folder.folded,
      // A mirror stops copying keys after 2000. Keys no incoming folder claims stay on this one.
      keys: [
        ...folder.keys,
        ...(current?.keys.filter((key) => !claimed.has(key) && !folder.keys.includes(key)) ?? [])
      ],
      ...appearanceFrom(current, folder)
    }
  })
  for (const folder of layout.folders) {
    if (seen.has(folder.id)) {
      continue
    }
    folders.push({ ...folder, keys: folder.keys.filter((key) => !claimed.has(key)) })
  }
  const loose = layout.loose.filter((key) => isFolderKey(key) || !claimed.has(key))
  const next = withFolderSlots(folders, loose)
  return JSON.stringify(next) === JSON.stringify(layout) ? layout : next
}
