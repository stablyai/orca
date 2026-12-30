import { lstat, open, readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Worktree } from '#shared/worktree/types'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { isPathAbsentError } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { resolveGitMetadataPath } from '#shared/git/metadata/git-metadata-path'
import { getPersistedWorkspaceCleanupActivityAt } from '#shared/workspace-cleanup/workspace-cleanup'
import type { WorkspaceCleanupGitRoute } from './workspace-cleanup-git-route'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  WorkspaceCleanupScanCancelledError,
  throwIfWorkspaceCleanupScanAborted,
  withWorkspaceCleanupTimeout
} from './workspace-cleanup-scan-primitives'

type StatPath = (targetPath: string) => Promise<{ mtimeMs: number }>
type NoteFailure = (error: unknown) => void
type ReadTextFile = (targetPath: string, options?: { tailBytes?: number }) => Promise<string>

// Read only the newest reflog entry; full histories can span megabytes per checkout.
const REFLOG_TAIL_BYTES = 8192

// Git never writes a tab or NUL into a message; either one means a damaged line.
const REFLOG_ENTRY =
  /^(?:[0-9a-f]{40} [0-9a-f]{40}|[0-9a-f]{64} [0-9a-f]{64}) [^<>\t\0]*<[^<>\t\0]*> (\d{1,11}) [-+]\d{4}(?:\t([^\t\0]*)|\r?)$/
// In a message, this may be an entry Git appended to a cut-off line.
const REFLOG_HEADER_END = /> \d+ [-+]\d{4}/

export function resolvePersistedWorkspaceCleanupActivityWorktree(worktree: Worktree): Worktree {
  const persistedActivityAt = getPersistedWorkspaceCleanupActivityAt(worktree)
  if (persistedActivityAt <= worktree.lastActivityAt) {
    return worktree
  }
  return { ...worktree, lastActivityAt: persistedActivityAt }
}

type FsActivity = { at: number; unreadable: boolean }

export type WorkspaceCleanupFsActivityCache = Map<string, Promise<FsActivity>>

/** `activityUnreadable`: the files that date its last use could not be read, so its age is a guess. */
export type WorkspaceCleanupActivity = { worktree: Worktree; activityUnreadable: boolean }

export async function resolveWorkspaceCleanupActivityWorktree(
  route: WorkspaceCleanupGitRoute,
  worktree: Worktree,
  statPath: StatPath = statLocalPath,
  readTextFile: ReadTextFile = readLocalTextFile,
  // Folder workspace instances share filesystem probes; cache by path for this scan.
  fsActivityCache?: WorkspaceCleanupFsActivityCache,
  isFolder = false,
  signal?: AbortSignal
): Promise<WorkspaceCleanupActivity> {
  const { at, unreadable } = await resolveWorkspaceCleanupActivityAt(
    route,
    worktree,
    statPath,
    readTextFile,
    isFolder,
    fsActivityCache,
    signal
  )
  return {
    worktree: at <= worktree.lastActivityAt ? worktree : { ...worktree, lastActivityAt: at },
    activityUnreadable: unreadable
  }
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
  isFolder: boolean,
  fsActivityCache?: WorkspaceCleanupFsActivityCache,
  signal?: AbortSignal
): Promise<FsActivity> {
  const persistedActivityAt = getPersistedWorkspaceCleanupActivityAt(worktree)
  // Remote paths cannot establish activity through this client's local filesystem.
  if (route.kind !== 'local') {
    return { at: persistedActivityAt, unreadable: false }
  }

  let filesystemActivity = fsActivityCache?.get(worktree.path)
  if (!filesystemActivity) {
    filesystemActivity = getNewestLocalWorktreeActivityAt(
      worktree.path,
      statPath,
      readTextFile,
      isFolder,
      signal
    )
    fsActivityCache?.set(worktree.path, filesystemActivity)
  }
  const { at, unreadable } = await filesystemActivity
  return { at: Math.max(persistedActivityAt, at), unreadable }
}

async function getNewestLocalWorktreeActivityAt(
  worktreePath: string,
  statPath: StatPath,
  readTextFile: ReadTextFile,
  isFolder: boolean,
  signal?: AbortSignal
): Promise<FsActivity> {
  const failures: unknown[] = []
  const noteFailure: NoteFailure = (error) => failures.push(error)
  const noteUnlessAbsent: NoteFailure = (error) => {
    if (!isPathAbsentError(error)) {
      failures.push(error)
    }
  }
  let rootStatFailed = false
  let reflogAbsent = false
  const gitPath = path.join(worktreePath, '.git')
  const gitDirPath = isFolder
    ? null
    : await readLocalWorktreeGitDir(worktreePath, gitPath, readTextFile, noteFailure)
  // Exclude gitdir/log mtimes touched by maintenance and index rewritten by this scan's own git status.
  const gitDirProbes = gitDirPath
    ? [
        readMtime(path.join(gitDirPath, 'HEAD'), statPath, noteFailure),
        // A checkout may never have had these two.
        readMtime(path.join(gitDirPath, 'COMMIT_EDITMSG'), statPath, noteUnlessAbsent),
        readMtime(path.join(gitDirPath, 'ORIG_HEAD'), statPath, noteUnlessAbsent),
        readNewestReflogEntryAt(path.join(gitDirPath, 'logs', 'HEAD'), readTextFile, (error) => {
          reflogAbsent = isPathAbsentError(error)
          noteUnlessAbsent(error)
        })
      ]
    : []
  const timestamps = await Promise.all([
    readMtime(worktreePath, statPath, (error) => {
      rootStatFailed = true
      noteFailure(error)
    }),
    ...(isFolder ? [] : [readMtime(gitPath, statPath, noteFailure)]),
    ...gitDirProbes
  ])
  const at = Math.max(0, ...timestamps)
  if (isFolder) {
    return { at, unreadable: rootStatFailed }
  }
  const sawFiles = failures.length === 0 && gitDirPath !== null
  if (sawFiles && !reflogAbsent) {
    return { at, unreadable: false }
  }
  if (!sawFiles && (failures.length === 0 || !failures.every(isPathAbsentError))) {
    return { at, unreadable: true }
  }
  // "Not found" can be false on a WSL share, and a reftable repo has no such file: Git has the last word.
  const gitActivityAt = await readNewestReflogEntryThroughGit(worktreePath, signal)
  return {
    at: Math.max(at, gitActivityAt ?? 0),
    unreadable: gitActivityAt === null || (gitActivityAt === 0 && !sawFiles)
  }
}

/** 0 when Git keeps no entry, null when it cannot say. */
async function readNewestReflogEntryThroughGit(
  worktreePath: string,
  scanSignal?: AbortSignal
): Promise<number | null> {
  try {
    throwIfWorkspaceCleanupScanAborted(scanSignal)
    // The explicit git dir keeps an enclosing repo from answering. A slow Git costs only this row.
    const { stdout } = await withWorkspaceCleanupTimeout(
      (signal) =>
        gitExecFileAsync(
          ['--git-dir=.git', 'log', '-g', '-1', '--date=unix', '--format=%gd', 'HEAD', '--'],
          { cwd: worktreePath, admissionTier: 'background', signal }
        ),
      WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS / 2,
      'Timed out reading the newest reflog entry.',
      scanSignal
    )
    return Number(/@\{(\d+)\}/.exec(stdout)?.[1] ?? 0) * 1000
  } catch {
    return null
  }
}

// Reflog entry times survive metadata churn; empty expired logs fall back to other probes.
async function readNewestReflogEntryAt(
  reflogPath: string,
  readTextFile: ReadTextFile,
  noteFailure: NoteFailure
): Promise<number> {
  try {
    const tail = await readTextFile(reflogPath, { tailBytes: REFLOG_TAIL_BYTES })
    let newest = parseNewestReflogEntryAt(tail, false)
    if (!newest) {
      const whole = await readTextFile(reflogPath)
      newest = whole === '' ? 0 : parseNewestReflogEntryAt(whole, true)
    }
    if (newest === null) {
      throw new Error('The newest reflog entry is damaged.')
    }
    return newest
  } catch (error) {
    noteFailure(error)
    return 0
  }
}

/** Null unless the newest entry is whole and unambiguous: a wrong date could delete a used workspace. */
function parseNewestReflogEntryAt(reflog: string, isWholeFile: boolean): number | null {
  let newest = 0
  for (const line of reflog.split('\n').toReversed()) {
    if (line === '' || line === '\r') {
      continue
    }
    const [, seconds, message] = REFLOG_ENTRY.exec(line) ?? []
    if (seconds === undefined || (message && REFLOG_HEADER_END.test(message))) {
      return null
    }
    newest = Math.max(newest, Number(seconds) * 1000)
    // Past an entry without a message, the one before it guards against a clock set back.
    if (message !== undefined) {
      return newest
    }
  }
  return isWholeFile && newest > 0 ? newest : null
}

export async function readLocalWorktreeGitDir(
  worktreePath: string,
  gitPath: string,
  readTextFile: ReadTextFile,
  noteFailure?: NoteFailure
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
    noteFailure?.(error)
    return null
  }
}

async function readMtime(
  targetPath: string,
  statPath: StatPath,
  noteFailure: NoteFailure
): Promise<number> {
  try {
    const stats = await statPath(targetPath)
    return Number.isFinite(stats.mtimeMs) ? stats.mtimeMs : 0
  } catch (error) {
    noteFailure(error)
    return 0
  }
}

/** What is left once the checkout's own files cannot be asked. */
export function persistedWorkspaceCleanupActivity(worktree: Worktree): WorkspaceCleanupActivity {
  return {
    worktree: resolvePersistedWorkspaceCleanupActivityWorktree(worktree),
    activityUnreadable: true
  }
}

export async function resolveWorkspaceCleanupActivityWithTimeout(
  route: WorkspaceCleanupGitRoute,
  worktree: Worktree,
  onActivityStatsUnavailable: () => void,
  signal?: AbortSignal,
  fsActivityCache?: WorkspaceCleanupFsActivityCache,
  isFolder = false
): Promise<WorkspaceCleanupActivity> {
  try {
    return await withWorkspaceCleanupTimeout(
      (activitySignal) =>
        resolveWorkspaceCleanupActivityWorktree(
          route,
          worktree,
          undefined,
          undefined,
          fsActivityCache,
          isFolder,
          activitySignal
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
    return persistedWorkspaceCleanupActivity(worktree)
  }
}
