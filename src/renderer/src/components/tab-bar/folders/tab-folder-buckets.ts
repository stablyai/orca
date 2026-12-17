import type { TabFolder } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

/** The ungrouped tabs' bucket in the folder rail. */
export const UNGROUPED_BUCKET = ''

export type TabFolderBucket = {
  /** The folder's id, or `UNGROUPED_BUCKET`. */
  key: string
  folder: TabFolder | null
  /** Unpinned members, in strip order. */
  tabIds: string[]
}

export type TabFolderBuckets = {
  buckets: TabFolderBucket[]
  /** The bucket whose tabs the strip shows. */
  activeKey: string
  /** Tabs of the other buckets, which the strip leaves out. Pinned tabs always stay. */
  hidden: ReadonlySet<string>
}

/**
 * The strip shows one folder's tabs at a time: the active tab's folder, or the ungrouped tabs. With
 * no active tab it shows the first bucket that has any. Null when the pane has no folders.
 */
export function buildTabFolderBuckets(
  orderedIds: readonly string[],
  pinnedIds: ReadonlySet<string>,
  folders: readonly TabFolder[] | undefined,
  activeId: string | null
): TabFolderBuckets | null {
  if (!folders?.length) {
    return null
  }
  const folderOf = new Map<string, TabFolder>()
  for (const folder of folders) {
    for (const tabId of folder.tabIds) {
      folderOf.set(tabId, folder)
    }
  }
  const byKey = new Map<string, TabFolderBucket>(
    folders.map((folder) => [folder.id, { key: folder.id, folder, tabIds: [] }])
  )
  const ungrouped: TabFolderBucket = { key: UNGROUPED_BUCKET, folder: null, tabIds: [] }
  for (const tabId of orderedIds) {
    if (!pinnedIds.has(tabId)) {
      ;(byKey.get(folderOf.get(tabId)?.id ?? '') ?? ungrouped).tabIds.push(tabId)
    }
  }
  const buckets = [...byKey.values()].filter((bucket) => bucket.tabIds.length > 0)
  if (ungrouped.tabIds.length > 0) {
    buckets.push(ungrouped)
  }
  if (buckets.length === 0) {
    return null
  }
  const activeIsPinned = activeId !== null && pinnedIds.has(activeId)
  const activeBucket =
    activeId === null || activeIsPinned
      ? undefined
      : buckets.find((bucket) => bucket.tabIds.includes(activeId))
  // A pinned or missing active tab belongs to no bucket: keep showing the ungrouped tabs if any.
  const activeKey =
    activeBucket?.key ?? (ungrouped.tabIds.length > 0 ? UNGROUPED_BUCKET : buckets[0]!.key)
  const hidden = new Set(
    buckets.flatMap((bucket) => (bucket.key === activeKey ? [] : bucket.tabIds))
  )
  return { buckets, activeKey, hidden }
}

/** The tab a bucket opens on: its most recently active tab, or its first. */
export function tabToOpenInBucket(
  bucket: TabFolderBucket,
  recentTabIds: readonly string[] | undefined
): string | undefined {
  const members = new Set(bucket.tabIds)
  return recentTabIds?.findLast((tabId) => members.has(tabId)) ?? bucket.tabIds[0]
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
 * A tab's title as its folder's row shows it: without a leading copy of the folder's name
 * (`[name] `, `name: `, `name · `, `name - `, `name `), which the rail already shows.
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
