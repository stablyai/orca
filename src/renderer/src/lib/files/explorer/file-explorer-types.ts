import type { Dispatch, SetStateAction } from 'react'
import type { UserOpenedPathStat } from '@/lib/files/access/user-opened-local-path'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { DirEntryCursor } from '../../../../../shared/file-listing/file-dir-page'
import type { FileExplorerTreeOwner } from './file-explorer-worktree-snapshots'

export type FileExplorerOperationOwner =
  | { kind: 'local' }
  | { kind: 'ssh'; connectionId: string }
  | {
      kind: 'runtime'
      environmentId: string
      executionHostId: ExecutionHostId
      /** A Member's view of a shared bot's computer: read here, changed only by its Admins. */
      readOnly?: true
    }
  | { kind: 'unresolved' }

/** Whether files under `owner` are only read here: no new, rename, move, delete or save. */
export function fileExplorerOwnerReadOnly(owner: FileExplorerOperationOwner | undefined): boolean {
  return owner?.kind === 'runtime' && owner.readOnly === true
}

export type TreeNode = {
  name: string
  path: string
  relativePath: string
  isDirectory: boolean
  isSymlink?: boolean
  /** Shared by row copies until a new host listing replaces the target. */
  symlinkTarget?: { path: string }
  /** Inferred from an opened link, not the parent's latest host listing. */
  isDirectoryFromOpenedLink?: boolean
  depth: number
  /** Listed through a folder link that leads out of the project, so it opens by absolute path. */
  outsideProject?: true
  /** Host snapshot that produced this node. Destructive actions fail closed without it. */
  operationOwner?: FileExplorerOperationOwner
}

/** Keep loading outside dirCache to avoid rebuilding the tree; see file-explorer-dir-load-state.ts. */
/** The host's last listed entry of a partly listed folder; the next page starts after it. */
export type FileExplorerDirMore = { after: DirEntryCursor }

export type DirCache = {
  error?: string
  children: TreeNode[]
  operationOwner?: FileExplorerOperationOwner
  /** Present while the host holds entries not yet listed here. */
  more?: FileExplorerDirMore
  /** Entries added by the last page, before sorting, so a fully hidden page can pause scrolling. */
  lastPagePaths?: ReadonlySet<string>
  /** Listed in pages because it is too big for one remote reply; a refresh pages straight away. */
  paged?: true
  /** Listed through a project folder link that leads out of the project. */
  outsideProject?: true
}

/** Retry covered dir reads after supersession, but not unreadable roots, which would add one dead transport timeout per dir. */
export type FileExplorerTreeRefreshOutcome =
  | 'refreshed'
  | 'partial'
  | 'superseded'
  | 'root-unreadable'
export type FileExplorerTreeRefreshOptions = {
  wakeWslDistro?: boolean
  restoredSnapshot?: boolean
  /** Checked before every read after the root; false makes the refresh end 'superseded'. */
  canStartRead?: () => boolean
  /** Expanded dirs the caller already purged but React has not rendered without yet. */
  skipDir?: (dirPath: string) => boolean
}

export type UseFileExplorerTreeResult = {
  /** What the tree has read; right after a workspace switch it still belongs to the one being left. */
  dirCache: Record<string, DirCache>
  /** The active workspace's listings to paint: `dirCache`, or its saved ones until the switch resets. */
  shownDirCache: Record<string, DirCache>
  setDirCache: Dispatch<SetStateAction<Record<string, DirCache>>>
  /** Workspace whose committed root listing owns the rendered cache. */
  sourceWorkspaceId: string | null
  /** Dirs with a read in flight — kept out of dirCache so the row projection does not rebuild. */
  loadingDirPaths: ReadonlySet<string>
  rootCache: DirCache | undefined
  rootError: string | null
  loadDir: (
    dirPath: string,
    depth: number,
    options?: { force?: boolean; failOnError?: boolean; wakeWslDistro?: boolean }
  ) => Promise<boolean>
  statPath: (path: string) => Promise<UserOpenedPathStat>
  markPathAsDirectory: (path: string) => void
  refreshTree: (options?: FileExplorerTreeRefreshOptions) => Promise<FileExplorerTreeRefreshOutcome>
  /** `wakeWslDistro` only for a user act: it may start a stopped WSL distro. */
  refreshDir: (dirPath: string, options?: { wakeWslDistro?: boolean }) => Promise<void>
  /** Rereads folders with shared cache commits; `canStartRead` is checked before every read. */
  refreshDirGroup: (dirPaths: readonly string[], canStartRead: () => boolean) => Promise<void>
  /** Rereads open folders a reopened parent shows again, capped and never as a user act. */
  refreshReopenedDirs: (dirPaths: readonly string[], startAfter: Promise<unknown>) => Promise<void>
  /** Reads the next page of a folder a remote server listed only in part. */
  loadMoreDir: (dirPath: string) => Promise<void>
  /** True while a dir's cached listing predates the last full refresh that skipped it. */
  isDirStale: (dirPath: string) => boolean
  markDirsStale: (paths: string[]) => void
  resetAndLoad: (options?: { wakeWslDistro?: boolean }) => void
  /** The workspace and policy dirCache was listed for; kept across root failures. */
  getCacheOwner: () => FileExplorerTreeOwner | null
  /** Advances on every reset and unmount; reads from an older session never commit. */
  getLoadSession: () => number
  /** A restored snapshot whose own recheck settled without a verified full refresh. */
  hasUnverifiedRestore: () => boolean
  /** Whether a read of this dir (compared as the platform does) is still outstanding. */
  isDirLoadOutstanding: (dirPath: string) => boolean
  /** Supersedes subtree reads (or just the named listings) and returns the dirs whose loading marks were cleared. */
  invalidateDirLoads: (roots: ReadonlySet<string>, scope?: 'subtree' | 'exact') => readonly string[]
  /** Called when a restored snapshot's recheck settles unverified, so its owner can recover at once. */
  subscribeRestoreSettled: (listener: () => void) => () => void
}

/** Whether this person may change the file: menus and keys ask here. */
export function canWriteFileExplorerNode(
  node: Pick<TreeNode, 'outsideProject' | 'operationOwner'>
): boolean {
  return !node.outsideProject && !fileExplorerOwnerReadOnly(node.operationOwner)
}
