import { basename, dirname, isAbsolute, join, win32 } from 'node:path'
import { lstat, realpath, stat } from 'node:fs/promises'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isPathInsideOrEqual } from '../../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  DELETED_WORKSPACE_FOLDER_TOMBSTONE_MAX_AGE_MS,
  normalizeCapturedDeletedWorkspaceSessions,
  type CapturedDeletedWorkspaceSession,
  type DeletedWorkspaceFolderTombstone
} from '../../../../shared/workspace-cleanup/deleted-workspace-folder-tombstone'
import {
  wslMappedDriveAnswers,
  type WslMappedDriveAnswer
} from '../../../wsl/filesystem/wsl-mapped-drive-last-known'
import { isSafeCleanupPath, presence } from './folder-presence'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import type { RuntimeWorktreeLifecycleEvent } from '../../../runtime/workspaces/lifecycle/worktree-lifecycle-event'

function sanitizeLocalPaths(
  primaryPath: string,
  priorPaths: readonly string[] | undefined
): string[] | undefined {
  if (!priorPaths?.length) {
    return undefined
  }
  const seen = new Set<string>([primaryPath])
  const out: string[] = []
  for (const candidate of priorPaths) {
    if (
      typeof candidate === 'string' &&
      candidate.length > 0 &&
      isAbsolute(candidate) &&
      !parseWslUncPath(candidate) &&
      !seen.has(candidate)
    ) {
      seen.add(candidate)
      out.push(candidate)
    }
  }
  return out.length > 0 ? out : undefined
}

/** Records a bounded tombstone for every deleted local, non-WSL workspace, regardless of setting. */
export function recordDeletedWorkspaceTombstoneFromLifecycle(
  store: Pick<RuntimeStore, 'recordDeletedWorkspaceFolder'> | null | undefined,
  event: RuntimeWorktreeLifecycleEvent,
  now = Date.now()
): boolean {
  if (event.kind !== 'removed' || !store?.recordDeletedWorkspaceFolder) {
    return false
  }
  if (normalizeExecutionHostId(event.hostId) !== LOCAL_EXECUTION_HOST_ID) {
    return false
  }
  if (!event.worktreeId || !event.path || !isAbsolute(event.path) || parseWslUncPath(event.path)) {
    return false
  }
  const priorPaths = sanitizeLocalPaths(event.path, event.priorPaths)
  const capturedSessions = normalizeCapturedDeletedWorkspaceSessions(event.capturedSessions)
  store.recordDeletedWorkspaceFolder(
    {
      path: event.path,
      ...(priorPaths ? { priorPaths } : {}),
      ...(capturedSessions ? { capturedSessions } : {}),
      worktreeId: event.worktreeId,
      removedAt: now
    },
    now,
    event.isReplay ? { preserveExisting: true } : undefined
  )
  return true
}

/** Active (non-expired) deleted-workspace tombstones persisted on this host. */
export function readActiveDeletedWorkspaceTombstones(
  store: Pick<RuntimeStore, 'getDeletedWorkspaceFolders'>,
  now = Date.now()
): DeletedWorkspaceFolderTombstone[] {
  const cutoff = now - DELETED_WORKSPACE_FOLDER_TOMBSTONE_MAX_AGE_MS
  return (store.getDeletedWorkspaceFolders?.() ?? []).filter(
    (entry) => Number.isFinite(entry.removedAt) && entry.removedAt >= cutoff
  )
}

/** Folder-workspace tombstones by workspaceId (`folder:<id>` -> latest removedAt). */
export function readFolderWorkspaceTombstoneIds(
  store: Pick<RuntimeStore, 'getDeletedWorkspaceFolders'>,
  now = Date.now()
): Map<string, number> {
  const ids = new Map<string, number>()
  for (const entry of readActiveDeletedWorkspaceTombstones(store, now)) {
    if (parseWorkspaceKey(entry.worktreeId)?.type !== 'folder') {
      continue
    }
    const prev = ids.get(entry.worktreeId)
    ids.set(
      entry.worktreeId,
      prev === undefined ? entry.removedAt : Math.max(prev, entry.removedAt)
    )
  }
  return ids
}

export type DeletedFolderCapturedSessionsEntry = {
  workspaceId: string
  folderPath: string
  removedAt: number
  capturedSessions: CapturedDeletedWorkspaceSession[]
}

/** Active folder-workspace tombstones that captured terminal-agent provider session IDs. */
export function readFolderWorkspaceCapturedSessions(
  store: Pick<RuntimeStore, 'getDeletedWorkspaceFolders'>,
  now = Date.now()
): DeletedFolderCapturedSessionsEntry[] {
  const out: DeletedFolderCapturedSessionsEntry[] = []
  for (const entry of readActiveDeletedWorkspaceTombstones(store, now)) {
    if (
      parseWorkspaceKey(entry.worktreeId)?.type !== 'folder' ||
      !entry.capturedSessions?.length ||
      !isAbsolute(entry.path) ||
      parseWslUncPath(entry.path)
    ) {
      continue
    }
    out.push({
      workspaceId: entry.worktreeId,
      folderPath: entry.path,
      removedAt: entry.removedAt,
      capturedSessions: entry.capturedSessions
    })
  }
  return out
}

/**
 * Canonical containment check for an existing folder workspace: resolves symlinks via `realpath`
 * before checking `isPathInsideOrEqual`, and rejects `..` segments and dangling/outward symlinks.
 */
export async function isCwdInsideExistingFolder(
  cwd: string | null | undefined,
  folderPath: string,
  realFolder?: string | null,
  answers: readonly WslMappedDriveAnswer[] | undefined = wslMappedDriveAnswers()
): Promise<boolean> {
  if (
    !cwd ||
    !folderPath ||
    !isSafeCleanupPath(cwd, answers) ||
    !isSafeCleanupPath(folderPath, answers) ||
    cwd.split(/[\\/]+/).includes('..')
  ) {
    return false
  }
  if (process.platform === 'win32') {
    return (
      win32.isAbsolute(cwd) &&
      win32.isAbsolute(folderPath) &&
      (await presence(folderPath)) === 'present' &&
      isPathInsideOrEqual(win32.resolve(folderPath), win32.resolve(cwd))
    )
  }
  const canonicalFolder =
    realFolder !== undefined ? realFolder : await realpath(folderPath).catch(() => null)
  if (!canonicalFolder) {
    return false
  }
  const realCwd = await realpath(cwd).catch(() => null)
  if (realCwd) {
    return isPathInsideOrEqual(canonicalFolder, realCwd)
  }
  // If `cwd` is a deleted subdirectory, walk up raw segments; reject any dangling symlink.
  let current = cwd
  const rest: string[] = []
  for (;;) {
    const linkStats = await lstat(current).catch(() => null)
    if (linkStats?.isSymbolicLink()) {
      return false
    }
    const parent = dirname(current)
    if (parent === current) {
      return false
    }
    const name = basename(current)
    if (name === '..' || name === '.') {
      return false
    }
    rest.unshift(name)
    current = parent
    const realAncestor = await realpath(current).catch(() => null)
    if (realAncestor) {
      return isPathInsideOrEqual(canonicalFolder, join(realAncestor, ...rest))
    }
  }
}

export function mergeTombstoneKeys(
  base: ReadonlyMap<string, number>,
  extra?: ReadonlyMap<string, number>
): Map<string, number> {
  const merged = new Map(base)
  for (const [key, removedAt] of extra ?? []) {
    const prev = merged.get(key)
    merged.set(key, prev === undefined ? removedAt : Math.max(prev, removedAt))
  }
  return merged
}

const foldTombstoneName = (name: string): string =>
  process.platform === 'linux' ? name : name.normalize('NFC').toUpperCase().toLowerCase()

const dirIdentityOf = (path: string): Promise<string | null> =>
  stat(path, { bigint: true }).then(
    (stats) => (stats.isDirectory() && stats.ino !== 0n ? `${stats.dev}:${stats.ino}` : null),
    () => null
  )

/** Resolves active non-folder tombstones into `tombstoneKeys` and `scopePaths` entries. */
export async function collectTombstoneScope(
  store: Pick<RuntimeStore, 'getDeletedWorkspaceFolders'>,
  claims: ReadonlySet<string>,
  ids: ReadonlySet<string>,
  scope: Set<string>,
  now: number,
  signal?: AbortSignal
): Promise<Map<string, number>> {
  const tombstoneKeys = new Map<string, number>()
  const wslMappedDrives = wslMappedDriveAnswers()
  const parentIdCache = new Map<string, Promise<string | null>>()
  const realParentCache = new Map<string, Promise<string | null>>()
  const cachedParentId = (dir: string): Promise<string | null> => {
    let pending = parentIdCache.get(dir)
    if (!pending) {
      pending = dirIdentityOf(dir)
      parentIdCache.set(dir, pending)
    }
    return pending
  }
  const cachedRealParent = (dir: string): Promise<string | null> => {
    let pending = realParentCache.get(dir)
    if (!pending) {
      pending = realpath(dir).catch(() => null)
      realParentCache.set(dir, pending)
    }
    return pending
  }
  for (const tombstone of readActiveDeletedWorkspaceTombstones(store, now)) {
    signal?.throwIfAborted()
    // Folder workspaces keep their folder on disk; path scope never matches them.
    if (parseWorkspaceKey(tombstone.worktreeId)?.type === 'folder') {
      continue
    }
    for (const candidate of [tombstone.path, ...(tombstone.priorPaths ?? [])]) {
      if (!candidate || !isAbsolute(candidate) || !isSafeCleanupPath(candidate, wslMappedDrives)) {
        continue
      }
      const parent = dirname(candidate)
      const name = basename(candidate)
      if (!name || parent === candidate) {
        continue
      }
      const parentId = await cachedParentId(parent)
      if (!parentId) {
        continue
      }
      const key = `${parentId}/${foldTombstoneName(name)}`
      const prev = tombstoneKeys.get(key)
      tombstoneKeys.set(
        key,
        prev === undefined ? tombstone.removedAt : Math.max(prev, tombstone.removedAt)
      )
      // Nested parents and live claims are already covered; skip redundant scope paths.
      if (ids.has(parentId) || claims.has(key)) {
        continue
      }
      scope.add(candidate)
      const realParent = await cachedRealParent(parent)
      if (realParent && realParent !== parent) {
        scope.add(join(realParent, name))
      }
    }
  }
  return tombstoneKeys
}
