import {
  botFolderId,
  botFolderKey,
  botFolderPath,
  indexBotFolders,
  isBotFolderKey
} from '../../../../shared/bots/bot-folder-tree'
import type { BotFolder, FolderLayout, FolderPlacement } from './bot-sidebar-folders'

// The folder list owns relative root folder order, including after a reorder in an older client.
export function readFolderSlots(roots: readonly BotFolder[], order: readonly string[]): string[] {
  const first = order.findIndex((key) => !isBotFolderKey(key))
  if (first === -1) {
    return []
  }
  const suffix = order.slice(first)
  let index = roots.length - suffix.filter(isBotFolderKey).length
  return suffix.map((key) => (isBotFolderKey(key) ? botFolderKey(roots[index++]!.id) : key))
}

export function rootOrder(
  layout: FolderLayout,
  roots: readonly BotFolder[],
  unplaced: readonly string[] = []
): string[] {
  const leading = roots.length - layout.loose.filter(isBotFolderKey).length
  return [
    ...roots.slice(0, leading).map((folder) => botFolderKey(folder.id)),
    ...unplaced,
    ...layout.loose
  ]
}

export function unplacedRootKeys(
  layout: FolderLayout,
  byKey: ReadonlyMap<string, BotFolder>,
  entries: readonly string[]
): string[] {
  const known = new Set(layout.loose)
  return entries.filter((key) => !isBotFolderKey(key) && !known.has(key) && !byKey.has(key))
}

function withRootOrder(folders: BotFolder[], order: string[]): FolderLayout {
  const byKey = new Map(folders.map((folder) => [botFolderKey(folder.id), folder]))
  const roots = order.flatMap((key) => {
    const folder = byKey.get(key)
    if (!folder) {
      return []
    }
    byKey.delete(key)
    return [folder]
  })
  return { folders: [...roots, ...byKey.values()], loose: readFolderSlots(roots, order) }
}

export function unfoldFolderPath(layout: FolderLayout, key: string): FolderLayout {
  const { byKey } = indexBotFolders(layout.folders)
  const folded = new Set(botFolderPath(byKey, key).filter((folder) => folder.folded))
  return folded.size
    ? {
        ...layout,
        folders: layout.folders.map((folder) =>
          folded.has(folder) ? { ...folder, folded: false } : folder
        )
      }
    : layout
}

export function createBotFolder(
  layout: FolderLayout,
  folder: BotFolder,
  parentId: string | null
): FolderLayout {
  if (parentId === null) {
    return { ...layout, folders: [folder, ...layout.folders] }
  }
  const parent = layout.folders.find((item) => item.id === parentId)
  if (!parent) {
    return layout
  }
  const key = botFolderKey(folder.id)
  return unfoldFolderPath(
    {
      ...layout,
      folders: [
        ...layout.folders.map((item) =>
          item === parent ? { ...item, keys: [...item.keys, key] } : item
        ),
        folder
      ]
    },
    key
  )
}

export function deleteBotFolder(
  layout: FolderLayout,
  id: string,
  looseOrder: readonly string[] = []
): FolderLayout {
  const { byId, byKey, roots } = indexBotFolders(layout.folders)
  const folder = byId.get(id)
  if (!folder) {
    return layout
  }
  const key = botFolderKey(id)
  const parent = byKey.get(key)
  const folders = layout.folders.filter((item) => item !== folder)
  const promote = (keys: readonly string[], members: readonly string[]) =>
    keys.flatMap((entry) => (entry === key ? members : [entry]))
  if (parent) {
    return {
      ...layout,
      folders: folders.map((item) =>
        item === parent ? { ...item, keys: promote(item.keys, folder.keys) } : item
      )
    }
  }
  if (!folder.keys.some(isBotFolderKey)) {
    return { folders, loose: layout.loose.filter((entry) => entry !== key) }
  }
  const loose = layout.loose.length ? unplacedRootKeys(layout, byKey, looseOrder) : []
  const children = layout.loose.length ? folder.keys : folder.keys.filter(isBotFolderKey)
  return withRootOrder(folders, promote(rootOrder(layout, roots, loose), children))
}

// Seed manual order from the current non-Manual display order before applying a positional drop.
export function snapshotVisibleOrder(
  layout: FolderLayout,
  visibleOrder: readonly string[]
): FolderLayout {
  const rank = new Map(visibleOrder.map((key, index) => [key, index]))
  const { roots, byKey } = indexBotFolders(layout.folders)
  const folders = layout.folders.map((folder) => {
    const children: string[] = []
    const visible: string[] = []
    const hidden: string[] = []
    for (const key of folder.keys) {
      if (isBotFolderKey(key)) {
        children.push(key)
      } else if (rank.has(key)) {
        visible.push(key)
      } else {
        hidden.push(key)
      }
    }
    visible.sort((left, right) => rank.get(left)! - rank.get(right)!)
    return { ...folder, keys: [...children, ...visible, ...hidden] }
  })
  const visibleLoose = visibleOrder.filter((key) => !byKey.has(key))
  const hiddenLoose = layout.loose.filter(
    (key) => !isBotFolderKey(key) && !byKey.has(key) && !rank.has(key)
  )
  return withRootOrder(folders, [
    ...roots.map((folder) => botFolderKey(folder.id)),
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
  const { byId, byKey, roots } = indexBotFolders(layout.folders)
  const dest = place.folder === null ? null : byId.get(place.folder)
  if (dest === undefined || (!layout.folders.length && !layout.loose.length)) {
    return layout
  }
  const anchor = place.relativeTo
  const blocked = new Set(dest ? [dest, ...botFolderPath(byKey, botFolderKey(dest.id))] : [])
  const moving = new Set<string>()
  let hasFolder = false
  for (const key of keys) {
    const id = botFolderId(key)
    if (id !== undefined) {
      const folder = byId.get(id)
      if (!folder || blocked.has(folder)) {
        return layout
      }
      hasFolder = true
    }
    if (anchor !== undefined || (dest ? byKey.get(key) !== dest : byKey.has(key))) {
      moving.add(key)
    }
  }
  if (!moving.size || (anchor !== undefined && moving.has(anchor))) {
    return layout
  }
  const remove = (items: string[]): string[] => items.filter((key) => !moving.has(key))
  const keepsHostOrder =
    !dest && !layout.loose.length && (anchor === undefined || (hasFolder && isBotFolderKey(anchor)))
  const unplaced = unplacedRootKeys(layout, byKey, looseOrder)
  const before = dest?.keys ?? rootOrder(layout, roots, keepsHostOrder ? [] : unplaced)
  const next = remove(before)
  const index = anchor === undefined ? next.length : next.indexOf(anchor)
  // A different window may have moved the anchor or deleted the dragged folder.
  if (index === -1) {
    return layout
  }
  next.splice(index + Number(anchor !== undefined && !!place.after), 0, ...moving)
  if (before.length === next.length && before.every((key, position) => key === next[position])) {
    return layout
  }
  const folders = layout.folders.map((folder) => ({
    ...folder,
    keys: dest === folder ? next : remove(folder.keys)
  }))
  if (dest) {
    const order = rootOrder(layout, roots, layout.loose.some(isBotFolderKey) ? unplaced : [])
    return withRootOrder(folders, remove(order))
  }
  return withRootOrder(folders, keepsHostOrder ? next.filter(isBotFolderKey) : next)
}

export function reorderFolder(
  layout: FolderLayout,
  id: string,
  target: string,
  after: boolean,
  manualOrder?: readonly string[]
): FolderLayout {
  const { byKey, roots } = indexBotFolders(layout.folders)
  const parent = byKey.get(id)
  if (byKey.get(target) !== parent) {
    return layout
  }
  if (parent || (manualOrder && (layout.loose.length || !isBotFolderKey(target)))) {
    return moveToFolder(
      layout,
      [id],
      { folder: parent?.id ?? null, relativeTo: target, after },
      manualOrder
    )
  }
  const from = roots.findIndex((folder) => botFolderKey(folder.id) === id)
  const to = roots.findIndex((folder) => botFolderKey(folder.id) === target)
  if (from === -1 || to === -1 || from === to) {
    return layout
  }
  const index = to - Number(from < to) + Number(after)
  if (from === index) {
    return layout
  }
  roots.splice(index, 0, ...roots.splice(from, 1))
  return {
    folders: [...roots, ...layout.folders.filter((folder) => byKey.has(botFolderKey(folder.id)))],
    loose: readFolderSlots(roots, layout.loose)
  }
}

// Reordering a folder among folders stays in the active sort; placing it among loose bots switches to Manual.
export function applyFolderReorderDrop(
  layout: FolderLayout,
  id: string,
  target: string,
  after: boolean,
  options: {
    manual: boolean
    savedOrder: readonly string[]
    visibleOrder: readonly string[]
  }
): { layout: FolderLayout; switchesToManual: boolean } {
  const switchesToManual = !options.manual && !isBotFolderKey(target)
  const base = switchesToManual ? snapshotVisibleOrder(layout, options.visibleOrder) : layout
  const order = options.manual
    ? options.savedOrder
    : switchesToManual
      ? options.visibleOrder
      : undefined
  const { byKey } = indexBotFolders(base.folders)
  const parent = byKey.get(target)
  const moved =
    byKey.get(id) === parent
      ? reorderFolder(base, id, target, after, order)
      : moveToFolder(base, [id], { folder: parent?.id ?? null, relativeTo: target, after }, order)
  if (moved === base) {
    return { layout, switchesToManual: false }
  }
  return { layout: moved, switchesToManual }
}
