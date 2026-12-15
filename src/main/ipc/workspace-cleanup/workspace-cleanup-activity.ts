import { lstat, open, readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Worktree } from '../../../shared/worktree/types'
import { resolveGitMetadataPath } from '../../../shared/git/metadata/git-metadata-path'
import { getPersistedWorkspaceCleanupActivityAt } from '../../../shared/workspace-cleanup/workspace-cleanup'
import type { WorkspaceCleanupGitRoute } from './workspace-cleanup-git-route'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  WorkspaceCleanupScanCancelledError,
  withWorkspaceCleanupTimeout
} from './workspace-cleanup-scan-primitives'

type StatPath = (targetPath: string) => Promise<{ mtimeMs: number }>
type ReadTextFile = (targetPath: string, options?: { tailBytes?: number }) => Promise<string>

// Read only the newest reflog entry; full histories can span megabytes per checkout.
const REFLOG_TAIL_BYTES = 8192

export function resolvePersistedWorkspaceCleanupActivityWorktree(worktree: Worktree): Worktree {
  const persistedActivityAt = getPersistedWorkspaceCleanupActivityAt(worktree)
  if (persistedActivityAt <= worktree.lastActivityAt) {
    return worktree
  }
  return { ...worktree, lastActivityAt: persistedActivityAt }
}

export type WorkspaceCleanupFsActivityCache = Map<string, Promise<number>>

export async function resolveWorkspaceCleanupActivityWorktree(
  route: WorkspaceCleanupGitRoute,
  worktree: Worktree,
  statPath: StatPath = statLocalPath,
  readTextFile: ReadTextFile = readLocalTextFile,
  // Folder workspace instances share filesystem probes; cache by path for this scan.
  fsActivityCache?: WorkspaceCleanupFsActivityCache
): Promise<Worktree> {
  const activityAt = await resolveWorkspaceCleanupActivityAt(
    route,
    worktree,
    statPath,
    readTextFile,
    fsActivityCache
  )
  if (activityAt <= worktree.lastActivityAt) {
    return worktree
  }
  return { ...worktree, lastActivityAt: activityAt }
}

async function statLocalPath(targetPath: string): Promise<{ mtimeMs: number }> {
  const stats = await lstat(targetPath)
  return { mtimeMs: Number(stats.mtimeMs) }
}

async function readLocalTextFile(
  targetPath: string,
  options?: { tailBytes?: number }
): Promise<string> {
  if (options?.tailBytes === undefined) {
    return readFile(targetPath, 'utf8')
  }
  const handle = await open(targetPath, 'r')
  try {
    const { size } = await handle.stat()
    const length = Math.min(options.tailBytes, size)
    if (length === 0) {
      return ''
    }
    const { buffer, bytesRead } = await handle.read({
      buffer: Buffer.alloc(length),
      position: size - length
    })
    return buffer.toString('utf8', 0, bytesRead)
  } finally {
    await handle.close()
  }
}

async function resolveWorkspaceCleanupActivityAt(
  route: WorkspaceCleanupGitRoute,
  worktree: Worktree,
  statPath: StatPath,
  readTextFile: ReadTextFile,
  fsActivityCache?: WorkspaceCleanupFsActivityCache
): Promise<number> {
  const persistedActivityAt = getPersistedWorkspaceCleanupActivityAt(worktree)
  // Remote paths cannot establish activity through this client's local filesystem.
  if (route.kind !== 'local') {
    return persistedActivityAt
  }

  let filesystemActivity = fsActivityCache?.get(worktree.path)
  if (!filesystemActivity) {
    filesystemActivity = readWorkspaceCleanupFilesystemActivity(
      worktree.path,
      statPath,
      readTextFile
    )
    fsActivityCache?.set(worktree.path, filesystemActivity)
  }
  return Math.max(persistedActivityAt, await filesystemActivity)
}

// WSL UNC stat can falsely return ENOENT; retain persisted activity when filesystem probes fail.
export async function readWorkspaceCleanupFilesystemActivity(
  worktreePath: string,
  statPath: StatPath = statLocalPath,
  readTextFile: ReadTextFile = readLocalTextFile,
  strict = false
): Promise<number> {
  const gitPath = path.join(worktreePath, '.git')
  const gitDirPath = await readLocalWorktreeGitDir(worktreePath, gitPath, readTextFile, strict)
  if (strict && !gitDirPath) {
    throw new Error('Missing Git metadata')
  }
  // Exclude gitdir/log mtimes touched by maintenance and index rewritten by this scan's own git status.
  const gitDirProbes = gitDirPath
    ? [
        readMtime(path.join(gitDirPath, 'HEAD'), statPath, strict),
        readMtime(path.join(gitDirPath, 'COMMIT_EDITMSG'), statPath, strict, true),
        readMtime(path.join(gitDirPath, 'ORIG_HEAD'), statPath, strict, true),
        readNewestReflogEntryAt(path.join(gitDirPath, 'logs', 'HEAD'), readTextFile, strict)
      ]
    : []
  const timestamps = await Promise.all([
    readMtime(worktreePath, statPath, strict),
    readMtime(gitPath, statPath, strict),
    ...gitDirProbes
  ])
  return Math.max(0, ...timestamps)
}

// Reflog entry times survive metadata churn; empty expired logs fall back to other probes.
async function readNewestReflogEntryAt(
  reflogPath: string,
  readTextFile: ReadTextFile,
  strict = false
): Promise<number> {
  try {
    // A tail cut can start mid-line; scanning backward for the last parseable
    // entry tolerates that.
    const tail = await readTextFile(reflogPath, { tailBytes: REFLOG_TAIL_BYTES })
    const newestFromTail = parseNewestReflogEntryAt(tail)
    if (newestFromTail !== 0 || tail.length === 0) {
      return newestFromTail
    }
    // Oversized entries can place their timestamp before the tail window.
    return parseNewestReflogEntryAt(await readTextFile(reflogPath))
  } catch (error) {
    if (strict && !isAbsent(error)) {
      throw error
    }
    return 0
  }
}

function parseNewestReflogEntryAt(reflog: string): number {
  const lines = reflog.split('\n')
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    // The trailing timezone + tab anchors the capture, so no digit-count floor is needed.
    const seconds = /\s(\d{1,11})\s[-+]\d{4}\t/.exec(lines[index] ?? '')?.[1]
    if (seconds) {
      return Number(seconds) * 1000
    }
  }
  return 0
}

export async function readLocalWorktreeGitDir(
  worktreePath: string,
  gitPath: string,
  readTextFile: ReadTextFile,
  strict = false
): Promise<string | null> {
  try {
    const contents = await readTextFile(gitPath)
    const match = /^gitdir:\s*(.+)\s*$/im.exec(contents)
    if (!match) {
      return null
    }
    const gitDir = match[1]?.trim()
    if (!gitDir) {
      return null
    }
    // Linked Git metadata is external; resolve pointers in the writing Git's namespace, including WSL guest paths.
    return resolveGitMetadataPath(worktreePath, gitDir)
  } catch (error) {
    if (strict) {
      if (error instanceof Error && 'code' in error && error.code === 'EISDIR') {
        return gitPath
      }
      throw error
    }
    return null
  }
}

async function readMtime(
  targetPath: string,
  statPath: StatPath,
  strict = false,
  optional = false
): Promise<number> {
  try {
    const stats = await statPath(targetPath)
    return Number.isFinite(stats.mtimeMs) ? stats.mtimeMs : 0
  } catch (error) {
    if (strict && !(optional && isAbsent(error))) {
      throw error
    }
    return 0
  }
}

function isAbsent(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}
export async function resolveWorkspaceCleanupActivityWithTimeout(
  route: WorkspaceCleanupGitRoute,
  worktree: Worktree,
  onActivityStatsUnavailable: () => void,
  signal?: AbortSignal,
  fsActivityCache?: WorkspaceCleanupFsActivityCache
): Promise<Worktree> {
  try {
    return await withWorkspaceCleanupTimeout(
      () =>
        resolveWorkspaceCleanupActivityWorktree(
          route,
          worktree,
          undefined,
          undefined,
          fsActivityCache
        ),
      WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
      'Timed out reading worktree activity.',
      signal
    )
  } catch (error) {
    if (error instanceof WorkspaceCleanupScanCancelledError) {
      throw error
    }
    onActivityStatsUnavailable()
    console.warn('Workspace cleanup activity scan failed', error)
    return resolvePersistedWorkspaceCleanupActivityWorktree(worktree)
  }
}
