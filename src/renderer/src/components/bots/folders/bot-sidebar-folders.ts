import { translate } from '@/i18n/i18n'
import {
  sanitizeRepoIcon,
  type RepoIcon
} from '../../../../../shared/repository/appearance/repo-icon'
import { movingKeys } from './bot-folder-drop-plan'
import { normalizeRepoBadgeColor } from '../../../../../shared/repository/appearance/repo-badge-color'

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

export const BOT_DIVIDER_LABEL_MAX_LENGTH = 48
const DIVIDER_KEY_PREFIX = 'divider:'

export type BotFolder = {
  id: string
  name: string
  icon: FolderIcon
  color?: string
  folded: boolean
  keys: string[]
}
type BotDivider = {
  id: string
  label?: string
}
// loose stores the manual order starting at the first ungrouped entry. Older writers retain unknown row keys.
export type FolderLayout = { folders: BotFolder[]; loose: string[]; dividers?: BotDivider[] }
export type FolderPlacement = { folder: string | null; relativeTo?: string; after?: boolean }

export function isDividerKey(key: string): boolean {
  return key.startsWith(DIVIDER_KEY_PREFIX)
}

export function dividerKey(id: string): string {
  return `${DIVIDER_KEY_PREFIX}${id}`
}

function dividerIdFromKey(key: string): string {
  return key.slice(DIVIDER_KEY_PREFIX.length)
}

function normalizeDividerLabel(raw: unknown): string | undefined {
  if (typeof raw !== 'string') {
    return undefined
  }
  const trimmed = raw.trim().slice(0, BOT_DIVIDER_LABEL_MAX_LENGTH).trim()
  return trimmed || undefined
}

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
  const dividerIds = new Set<string>()
  const parsedDividers: BotDivider[] = []
  if (Array.isArray(value.dividers)) {
    for (const item of value.dividers) {
      if (!item || typeof item !== 'object') {
        continue
      }
      const { id, label } = item
      if (typeof id !== 'string' || !id || dividerIds.has(id)) {
        continue
      }
      dividerIds.add(id)
      const normalizedLabel = normalizeDividerLabel(label)
      parsedDividers.push(normalizedLabel ? { id, label: normalizedLabel } : { id })
    }
  }
  const clean = (keys: string[], root = false): string[] =>
    keys.filter((key) => {
      if (typeof key !== 'string' || !key || claimed.has(key)) {
        return false
      }
      if (key.startsWith('folder:') && (!root || !ids.has(key.slice(7)))) {
        return false
      }
      if (isDividerKey(key) && (!root || !dividerIds.has(dividerIdFromKey(key)))) {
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
  const loose = clean(value.loose ?? [], true)
  const placedDividers = new Set(loose.filter(isDividerKey).map(dividerIdFromKey))
  const dividers = parsedDividers.filter((divider) => placedDividers.has(divider.id))
  return withFolderSlots(folders, loose, dividers)
}

export function deleteBotFolder(layout: FolderLayout, id: string): FolderLayout {
  return withFolderSlots(
    layout.folders.filter((f) => f.id !== id),
    layout.loose.filter((key) => key !== `folder:${id}`),
    layout.dividers
  )
}

export function insertBotDivider(
  layout: FolderLayout,
  {
    id,
    label,
    relativeTo,
    after = true
  }: {
    id: string
    label?: string
    relativeTo?: string
    after?: boolean
  },
  looseOrder: readonly string[] = []
): FolderLayout {
  if (!id || layout.dividers?.some((divider) => divider.id === id)) {
    return layout
  }
  const filed = new Set(layout.folders.flatMap((folder) => folder.keys))
  const known = new Set(layout.loose)
  const unplaced = looseOrder.filter((key) => !known.has(key) && !filed.has(key))
  const order = rootOrder(layout, unplaced)
  const anchorIndex = relativeTo === undefined ? -1 : order.indexOf(relativeTo)
  if (relativeTo !== undefined && anchorIndex === -1) {
    return layout
  }
  const insertAt = relativeTo !== undefined ? anchorIndex + Number(after) : order.length
  const nextOrder = order.toSpliced(insertAt, 0, dividerKey(id))
  const cleanLabel = normalizeDividerLabel(label)
  const nextDivider: BotDivider = cleanLabel ? { id, label: cleanLabel } : { id }
  return withFolderSlots(layout.folders, nextOrder, [...(layout.dividers ?? []), nextDivider])
}

export function renameBotDivider(layout: FolderLayout, id: string, label: string): FolderLayout {
  const existing = layout.dividers?.find((divider) => divider.id === id)
  if (!existing) {
    return layout
  }
  const cleanLabel = normalizeDividerLabel(label)
  if (existing.label === cleanLabel) {
    return layout
  }
  return {
    ...layout,
    dividers: layout.dividers?.map((divider) =>
      divider.id === id ? (cleanLabel ? { id, label: cleanLabel } : { id }) : divider
    )
  }
}

export function deleteBotDivider(layout: FolderLayout, id: string): FolderLayout {
  const key = dividerKey(id)
  if (!layout.dividers?.some((divider) => divider.id === id) && !layout.loose.includes(key)) {
    return layout
  }
  const dividers = (layout.dividers ?? []).filter((divider) => divider.id !== id)
  const loose = layout.loose.filter((item) => item !== key)
  return withFolderSlots(layout.folders, loose, dividers)
}

export function isFolderKey(key: string): boolean {
  return key.startsWith('folder:')
}

// The folder list owns relative folder order, including after a reorder in an older client.
export function withFolderSlots(
  folders: BotFolder[],
  order: string[],
  dividers?: readonly BotDivider[]
): FolderLayout {
  const nextDividers = dividers?.length ? [...dividers] : undefined
  const first = order.findIndex((key) => !isFolderKey(key))
  if (first === -1) {
    return nextDividers ? { folders, loose: [], dividers: nextDividers } : { folders, loose: [] }
  }
  const suffix = order.slice(first)
  let index = folders.length - suffix.filter(isFolderKey).length
  const loose = suffix.map((key) => (isFolderKey(key) ? `folder:${folders[index++]!.id}` : key))
  return nextDividers ? { folders, loose, dividers: nextDividers } : { folders, loose }
}

export function rootOrder(layout: FolderLayout, unplaced: readonly string[]): string[] {
  const leading = layout.folders.length - layout.loose.filter(isFolderKey).length
  return [
    ...layout.folders.slice(0, leading).map((folder) => `folder:${folder.id}`),
    ...unplaced,
    ...layout.loose
  ]
}

function reinsertDividers(oldRoot: readonly string[], base: readonly string[]): string[] {
  if (!oldRoot.some(isDividerKey)) {
    return [...base]
  }
  const surviving = new Set(base)
  const leadingDividers: string[] = []
  let firstSurvivingAfterLeading: string | undefined
  const afterAnchor = new Map<string, string[]>()
  let lastAnchor: string | undefined
  for (const key of oldRoot) {
    if (isDividerKey(key)) {
      if (lastAnchor !== undefined) {
        const list = afterAnchor.get(lastAnchor)
        if (list) {
          list.push(key)
        } else {
          afterAnchor.set(lastAnchor, [key])
        }
      } else {
        leadingDividers.push(key)
      }
      continue
    }
    if (surviving.has(key)) {
      if (lastAnchor === undefined && leadingDividers.length > 0) {
        firstSurvivingAfterLeading = key
      }
      lastAnchor = key
    }
  }
  const result: string[] = []
  for (const key of base) {
    if (key === firstSurvivingAfterLeading) {
      result.push(...leadingDividers)
    }
    result.push(key)
    const following = afterAnchor.get(key)
    if (following) {
      result.push(...following)
    }
  }
  if (leadingDividers.length > 0 && firstSurvivingAfterLeading === undefined) {
    result.push(...leadingDividers)
  }
  return result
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
    (key) => !isFolderKey(key) && !isDividerKey(key) && !filed.has(key) && !rank.has(key)
  )
  const base = [...folders.map((folder) => `folder:${folder.id}`), ...visibleLoose, ...hiddenLoose]
  const nextOrder = layout.dividers?.length ? reinsertDividers(rootOrder(layout, []), base) : base
  return withFolderSlots(folders, nextOrder, layout.dividers)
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
  // A different window may have moved the anchor or deleted the dragged folder or divider.
  if (
    (anchor && index === -1) ||
    keys.some((key) => (isFolderKey(key) || isDividerKey(key)) && !before.includes(key))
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
    return withFolderSlots(folders, remove(order), layout.dividers)
  }
  if (keys.some(isFolderKey)) {
    const byId = new Map(folders.map((folder) => [`folder:${folder.id}`, folder]))
    return withFolderSlots(
      next.filter(isFolderKey).map((key) => byId.get(key)!),
      next,
      layout.dividers
    )
  }
  return withFolderSlots(folders, next, layout.dividers)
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
  return withFolderSlots(folders, layout.loose, layout.dividers)
}

export type FolderRow<T> = { kind: 'folder'; id: string; folder: BotFolder; members: T[] }
export type DividerRow = { kind: 'divider'; id: string; divider: BotDivider }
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
  const rows: (T | FolderRow<T> | DividerRow)[] = []
  const folders = new Map(layout.folders.map((f) => [`folder:${f.id}`, f]))
  const showDividers = manual && (entries.length > 0 || folders.size > 0)
  const dividers = showDividers
    ? new Map((layout.dividers ?? []).map((divider) => [dividerKey(divider.id), divider]))
    : new Map<string, BotDivider>()
  const known = new Set(layout.loose)
  const order = manual
    ? rootOrder(
        layout,
        [...loose.keys()].filter((key) => !known.has(key))
      )
    : [...folders.keys(), ...loose.keys()]
  const rootIds = order.filter((id) => folders.has(id) || loose.has(id) || dividers.has(id))
  for (const id of rootIds) {
    const divider = dividers.get(id)
    if (divider) {
      rows.push({ kind: 'divider', id, divider })
      continue
    }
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
