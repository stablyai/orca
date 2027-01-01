import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { useAppStore } from '@/store/index'
import { getFileExplorerOperationOwner } from './file-explorer-operation-owner'
import type { DirCache, FileExplorerTreeRefreshOptions } from './file-explorer-types'

// Bounds what Files keeps for workspaces it is not showing: the most recent, listings only. The
// entry total caps memory when trees are huge; the newest is kept whatever its size.
const MAX_WORKTREE_SNAPSHOTS = 32
const MAX_WORKTREE_SNAPSHOT_ENTRIES = 50_000

type FileExplorerWorktreeSnapshots<T> = {
  keep: (key: string, value: T) => void
  peek: (key: string) => T | undefined
  take: (key: string) => T | undefined
}

/** Outlives the Files panel so a return paints the last answer while the panel revalidates it. */
export function createFileExplorerWorktreeSnapshots<T>(
  countEntries: (value: T) => number
): FileExplorerWorktreeSnapshots<T> {
  const snapshots = new Map<string, { value: T; entries: number }>()
  let totalEntries = 0
  const take = (key: string): T | undefined => {
    const snapshot = snapshots.get(key)
    snapshots.delete(key)
    totalEntries -= snapshot?.entries ?? 0
    return snapshot?.value
  }
  return {
    keep: (key, value) => {
      take(key)
      const entries = countEntries(value)
      snapshots.set(key, { value, entries })
      totalEntries += entries
      for (const oldest of snapshots.keys()) {
        const fits =
          snapshots.size <= MAX_WORKTREE_SNAPSHOTS && totalEntries <= MAX_WORKTREE_SNAPSHOT_ENTRIES
        if (fits || oldest === key) {
          break
        }
        take(oldest)
      }
    },
    peek: (key) => snapshots.get(key)?.value,
    take
  }
}

// The operation owner keeps folder twins on different hosts apart, as FileExplorer's own key does.
export function fileExplorerWorktreeSnapshotKey(
  worktreeId: string | null | undefined,
  worktreePath: string,
  hostId?: ExecutionHostId
): string {
  return JSON.stringify([
    worktreeId ?? null,
    worktreePath,
    getFileExplorerOperationOwner(worktreeId, hostId)
  ])
}

/** The workspace a tree's listings were read for; `key` adds the folder-link policy to `workspaceKey`. */
export type FileExplorerTreeOwner = { key: string; rootPath: string; workspaceKey: string }

const treeSnapshots = createFileExplorerWorktreeSnapshots<Record<string, DirCache>>((dirCache) =>
  Object.values(dirCache).reduce((total, dir) => total + 1 + dir.children.length, 0)
)

export function fileExplorerTreeOwner(
  worktreeId: string | null | undefined,
  worktreePath: string | null,
  // Followed folder links survive rereads, so a tree listed under the other setting is not reused.
  followSymlinks = useAppStore.getState().settings?.followSymlinkedDirectories ?? false,
  hostId?: ExecutionHostId
): FileExplorerTreeOwner | null {
  if (!worktreePath) {
    return null
  }
  const workspaceKey = fileExplorerWorktreeSnapshotKey(worktreeId, worktreePath, hostId)
  return {
    key: JSON.stringify([workspaceKey, followSymlinks]),
    rootPath: worktreePath,
    workspaceKey
  }
}

/** Keeps a tree whose root listed; a pending or failed root has nothing worth repainting. */
export function keepFileExplorerTree(
  owner: FileExplorerTreeOwner | null,
  dirCache: Record<string, DirCache>
): void {
  const root = owner ? dirCache[owner.rootPath] : undefined
  if (owner && root && root.children.length > 0 && !root.error) {
    treeSnapshots.keep(owner.key, dirCache)
  }
}

/** The last listings of a workspace the tree has not switched to yet, to paint; the switch takes them. */
export function peekFileExplorerTree(
  next: FileExplorerTreeOwner | null
): Record<string, DirCache> | undefined {
  return next ? treeSnapshots.peek(next.key) : undefined
}

/** Keeps the tree being left for another workspace and hands back the next one's last listings. */
export function switchFileExplorerTree(
  leaving: FileExplorerTreeOwner | null,
  leavingCache: Record<string, DirCache>,
  next: FileExplorerTreeOwner | null
): Record<string, DirCache> | undefined {
  // Taken first so keeping the departing tree cannot evict the one being returned to.
  const restored = next ? treeSnapshots.take(next.key) : undefined
  if (leaving?.key !== next?.key) {
    keepFileExplorerTree(leaving, leavingCache)
  }
  return restored
}

/** Expanded folders a tree refresh rereads; the root is read on its own first. */
export function foldersToRecheck(
  expanded: ReadonlySet<string>,
  rootPath: string,
  dirCache: Readonly<Record<string, DirCache>>,
  options: FileExplorerTreeRefreshOptions | undefined
): { dirs: string[]; skipped: boolean } {
  // On a restore the expansion effect reads unlisted and empty folders (decideExpandedDirLoad).
  const dirs: string[] = []
  let skipped = false
  for (const dirPath of expanded) {
    if (
      dirPath === rootPath ||
      (options?.restoredSnapshot && !dirCache[dirPath]?.children.length)
    ) {
      continue
    }
    if (options?.skipDir?.(dirPath)) {
      skipped = true
    } else {
      dirs.push(dirPath)
    }
  }
  return { dirs, skipped }
}
