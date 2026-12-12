import type { ActivePluginWorktreeBadge } from '@/store/plugins/worktree-badges/plugin-worktree-badges'
import { findPluginBadgeFolders, type PluginBadgeSearchRoot } from './plugin-badge-folder-search'

type BadgeWhen = ActivePluginWorktreeBadge['when']
type FolderScanEntry = {
  root: PluginBadgeSearchRoot
  when: BadgeWhen
  folders: readonly string[]
  checkedAt: number
  pending: boolean
  /** Scans in a row that found nothing; each schedules a rescan until `MAX_EMPTY_RESCANS`. */
  misses: number
  retry: ReturnType<typeof setTimeout> | null
}

// Why: a new workspace can still be syncing files when its card mounts, so a scan is repeated.
const RESCAN_AFTER_MS = 30_000
const MAX_EMPTY_RESCANS = 3
// Why: workspaces no card shows are dropped once their scan is this old, so removed ones go too.
const UNWATCHED_TTL_MS = 10 * 60_000

const entries = new Map<string, FolderScanEntry>()
// Why kept apart from entries: a card subscribes before its first scan creates the entry.
const listenersByKey = new Map<string, Set<() => void>>()

/** How many cards currently show the scan under `key`. */
function watcherCount(key: string): number {
  return listenersByKey.get(key)?.size ?? 0
}

/** Identifies a scan by host, root and the search it runs, so badges with the same `when` share it. */
export function folderScanKey(root: PluginBadgeSearchRoot, when: BadgeWhen): string {
  return [root.connectionId ?? '', root.path, when.searchDepth, ...when.pathExists].join('\0')
}

/** Calls `listener` whenever a scan under one of `keys` changes; returns its unsubscribe. */
export function subscribeFolderScans(keys: readonly string[], listener: () => void): () => void {
  keys.forEach((key) => {
    const listeners = listenersByKey.get(key) ?? new Set()
    listenersByKey.set(key, listeners.add(listener))
  })
  return () =>
    keys.forEach((key) => {
      const listeners = listenersByKey.get(key)
      listeners?.delete(listener)
      if (listeners?.size) {
        return
      }
      listenersByKey.delete(key)
      const entry = entries.get(key)
      if (entry?.retry) {
        clearTimeout(entry.retry)
        entry.retry = null
      }
    })
}

const NO_FOLDERS: readonly string[] = []

/** A `useSyncExternalStore` snapshot reader for the folders each of `keys` found; it returns the
 *  same array until one of those scans changes. */
export function createFolderScanSnapshot(
  keys: readonly string[]
): () => readonly (readonly string[])[] {
  let last: readonly (readonly string[])[] = []
  return () => {
    const next = keys.map((key) => entries.get(key)?.folders ?? NO_FOLDERS)
    if (next.length !== last.length || next.some((folders, index) => folders !== last[index])) {
      last = next
    }
    return last
  }
}

/** Schedules the next rescan of a scan that found nothing, while a card still shows it. */
function scheduleEmptyRescan(key: string, entry: FolderScanEntry, now: number): void {
  if (entry.pending || entry.retry || watcherCount(key) === 0) {
    return
  }
  if (entry.folders.length > 0 || entry.misses === 0 || entry.misses > MAX_EMPTY_RESCANS) {
    return
  }
  entry.retry = setTimeout(
    () => {
      entry.retry = null
      if (watcherCount(key) > 0) {
        runFolderScan(key, entry)
      }
    },
    Math.max(0, entry.checkedAt + RESCAN_AFTER_MS - now)
  )
}

/** Runs the scan, keeping the previous folders meanwhile so the badge never flickers. */
function runFolderScan(key: string, entry: FolderScanEntry): void {
  entry.pending = true
  void findPluginBadgeFolders(entry.root, entry.when)
    .catch(() => [])
    .then((folders) => {
      const now = Date.now()
      Object.assign(entry, {
        folders,
        checkedAt: now,
        pending: false,
        misses: folders.length > 0 ? 0 : entry.misses + 1
      })
      listenersByKey.get(key)?.forEach((listener) => listener())
      scheduleEmptyRescan(key, entry, now)
    })
}

/** Drops scans no card shows whose result is older than `UNWATCHED_TTL_MS`. */
function pruneUnwatched(now: number): void {
  entries.forEach((entry, key) => {
    if (watcherCount(key) === 0 && !entry.pending && now - entry.checkedAt > UNWATCHED_TTL_MS) {
      entries.delete(key)
    }
  })
}

/** Starts a folder scan unless one is running or the last finished under `RESCAN_AFTER_MS` ago. */
export function requestFolderScan(root: PluginBadgeSearchRoot, when: BadgeWhen, now: number): void {
  const key = folderScanKey(root, when)
  const previous = entries.get(key)
  if (previous && (previous.pending || now - previous.checkedAt < RESCAN_AFTER_MS)) {
    scheduleEmptyRescan(key, previous, now)
    return
  }
  if (!previous) {
    pruneUnwatched(now)
  }
  const entry: FolderScanEntry = previous ?? {
    root,
    when,
    folders: [],
    checkedAt: 0,
    pending: false,
    misses: 0,
    retry: null
  }
  if (entry.retry) {
    clearTimeout(entry.retry)
    entry.retry = null
  }
  entries.set(key, entry)
  runFolderScan(key, entry)
}
