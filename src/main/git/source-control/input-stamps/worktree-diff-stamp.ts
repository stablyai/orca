import type { Stats } from 'node:fs'
import { lstat, readFile, stat } from 'node:fs/promises'
import * as path from 'node:path'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { joinWslUncGitPath } from '../../../../shared/file-access/wsl-paths'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { gitReportedPath } from '../git-pathspec'
import { findEnclosingGitDir, resolveGitCommonDir, resolveGitDir } from '../resolve-git-dir'

/** Stamp HEAD, index, routing metadata and working-file inputs without Git; null forbids caching. */
export type WorktreeDiffStamp = {
  /** Opaque; compare for equality only. */
  value: string
  /** Newest file timestamp any component reported, or -Infinity when every one was absent. */
  newestTimestampMs: number
  capturedAtMs: number
}

// Wait beyond FAT/exFAT's 2s timestamp bucket so another write cannot share a recent timestamp.
export const DIFF_STAMP_RACY_WRITE_MARGIN_MS = 2_000

// Bound concurrent fs.stat calls so large diff/status stamps cannot starve Node's libuv threadpool.
const STAMP_STAT_CONCURRENCY = 16
const MISSING = '-'
const ABSENT: StampComponent = { text: MISSING, timestampMs: Number.NEGATIVE_INFINITY }

type StampComponent = { text: string; timestampMs: number }

/** Refuse stamps within the timestamp bucket; separately count future timestamps to expose host/guest clock skew. */
export function canProveUnchangedByStamp(stamp: WorktreeDiffStamp): boolean {
  return stamp.capturedAtMs - stamp.newestTimestampMs >= DIFF_STAMP_RACY_WRITE_MARGIN_MS
}

/** Future component timestamps cannot satisfy the cache's freshness margin. */
export function isDiffStampClockSkewed(stamp: WorktreeDiffStamp): boolean {
  return Number.isFinite(stamp.newestTimestampMs) && stamp.newestTimestampMs > stamp.capturedAtMs
}

/** Stamp one read spanning several working files, such as a whole-worktree numstat; host paths stamp settings files. */
export async function readWorktreePathsDiffStamp(
  worktreePath: string,
  filePaths: readonly string[],
  options: Pick<GitRuntimeOptions, 'wslDistro'> = {},
  hostFilePaths: readonly string[] = []
): Promise<WorktreeDiffStamp | null> {
  return readStamp(worktreePath, [filePaths, hostFilePaths], filePaths, options, hostFilePaths)
}

/** Stamp HEAD and index for an already-resolved gitdir without a second `.git` lookup. */
export async function readHeadAndIndexStampForGitDir(
  gitDir: string
): Promise<WorktreeDiffStamp | null> {
  const capturedAtMs = Date.now()
  try {
    const [head, index] = await Promise.all([
      readHeadComponent(gitDir),
      readWorkingTreeComponent(path.join(gitDir, 'index'))
    ])
    if (!head) {
      return null
    }
    return {
      value: JSON.stringify([gitDir, head.text, index.text]),
      newestTimestampMs: Math.max(head.timestampMs, index.timestampMs),
      capturedAtMs
    }
  } catch {
    return null
  }
}

/** Stamp HEAD and index (including inode/ctime and freshness margin) without Git; null when unstampable. */
export async function readWorktreeHeadAndIndexStamp(
  worktreePath: string,
  options: Pick<GitRuntimeOptions, 'wslDistro'> = {}
): Promise<WorktreeDiffStamp | null> {
  try {
    const located = await findEnclosingGitDir(worktreePath, options)
    if (!located) {
      return null
    }
    return await readHeadAndIndexStampForGitDir(located.gitDir)
  } catch {
    return null
  }
}

/** Stamp files by absolute host path (for example Git config); null when any cannot be stamped. */
export async function readHostFilesStamp(
  filePaths: readonly string[]
): Promise<WorktreeDiffStamp | null> {
  const capturedAtMs = Date.now()
  try {
    const components = await mapWithConcurrency(
      filePaths,
      STAMP_STAT_CONCURRENCY,
      readWorkingTreeComponent
    )
    return {
      value: JSON.stringify([filePaths, ...components.map((component) => component.text)]),
      newestTimestampMs: Math.max(
        Number.NEGATIVE_INFINITY,
        ...components.map((component) => component.timestampMs)
      ),
      capturedAtMs
    }
  } catch {
    return null
  }
}

async function readStamp(
  worktreePath: string,
  readIdentity: unknown,
  workingTreePaths: readonly string[],
  options: Pick<GitRuntimeOptions, 'wslDistro'>,
  hostFilePaths: readonly string[] = []
): Promise<WorktreeDiffStamp | null> {
  const capturedAtMs = Date.now()
  try {
    // Git can run in the distro against a raw Linux worktree path while Node stats it through Win32.
    const hostWorktreePath = resolveWorktreeHostPath(worktreePath, options)
    if (!hostWorktreePath) {
      return null
    }
    // Retain distro options for non-drvfs gitdir pointers even after the worktree becomes a drive path.
    const gitDir = await resolveGitDir(hostWorktreePath, options)
    const [head, index, gitmodules, workingTreeComponents, hostFileComponents] = await Promise.all([
      readHeadComponent(gitDir),
      // Keep index stamps even when only stat metadata changed: dropping them would make staging invisible.
      readFileStampComponent(path.join(gitDir, 'index')),
      readFileStampComponent(path.join(hostWorktreePath, '.gitmodules')),
      workingTreePaths.length > 0
        ? mapWithConcurrency(workingTreePaths, STAMP_STAT_CONCURRENCY, (filePath) =>
            // Git compares a symlink itself, not the file it points to.
            readStatsComponent(
              joinWslUncGitPath(
                hostWorktreePath,
                gitReportedPath(filePath, worktreePath, options)
              ) ?? path.join(hostWorktreePath, filePath),
              lstat
            )
          )
        : Promise.resolve([ABSENT]),
      hostFilePaths.length > 0
        ? mapWithConcurrency(hostFilePaths, STAMP_STAT_CONCURRENCY, readWorkingTreeComponent)
        : Promise.resolve([])
    ])
    if (!head) {
      return null
    }
    const components = [head, index, gitmodules, ...workingTreeComponents, ...hostFileComponents]
    return {
      // Structural encoding avoids collisions when paths or refs contain separators.
      value: JSON.stringify([
        worktreePath,
        readIdentity,
        ...components.map((component) => component.text)
      ]),
      newestTimestampMs: Math.max(...components.map((component) => component.timestampMs)),
      capturedAtMs
    }
  } catch {
    return null
  }
}

/** Read loose ref content to detect commits without HEAD changes; packed/reftable/unborn tips use file stamps. */
async function readHeadComponent(gitDir: string): Promise<StampComponent | null> {
  const [head, commonDir] = await Promise.all([
    readTrimmedFile(path.join(gitDir, 'HEAD')),
    resolveGitCommonDir(gitDir)
  ])
  if (!head) {
    return null
  }
  const refName = head.match(/^ref:\s*(.+?)\s*$/)?.[1]
  if (!refName || !isSafeRefName(refName)) {
    // Detached HEAD already holds the object id; an unrecognized HEAD is covered by its own text.
    return { text: head, timestampMs: Number.NEGATIVE_INFINITY }
  }
  // Per-worktree refs (`refs/bisect`, `refs/worktree`) live beside the checkout; branches are shared.
  const [perWorktreeTip, sharedTip] = await Promise.all([
    readTrimmedFile(path.join(gitDir, refName)),
    commonDir === gitDir ? Promise.resolve(null) : readTrimmedFile(path.join(commonDir, refName))
  ])
  const looseTip = perWorktreeTip ?? sharedTip
  if (looseTip) {
    // A loose ref shadows any packed entry, so its bytes settle the tip on their own.
    return {
      text: JSON.stringify([head, 'loose', perWorktreeTip ? 'worktree' : 'common', looseTip]),
      timestampMs: Number.NEGATIVE_INFINITY
    }
  }
  const [packedRefs, reftable, reftableTables] = await Promise.all([
    readWorkingTreeComponent(path.join(commonDir, 'packed-refs')),
    readFileStampComponent(path.join(commonDir, 'reftable')),
    readTrimmedFile(path.join(commonDir, 'reftable', 'tables.list'))
  ])
  return {
    text: JSON.stringify([
      head,
      'packed',
      packedRefs.text,
      reftable.text,
      reftableTables ?? MISSING
    ]),
    timestampMs: Math.max(packedRefs.timestampMs, reftable.timestampMs)
  }
}

/** Keep a hand-edited HEAD from steering the stamp outside the repo's ref store. */
export function isSafeRefName(refName: string): boolean {
  const segments = refName.split(/[\\/]/)
  return (
    segments[0] === 'refs' &&
    segments.length > 1 &&
    segments.every((segment) => segment.length > 0 && segment !== '.' && segment !== '..') &&
    !path.isAbsolute(refName)
  )
}

async function readTrimmedFile(filePath: string): Promise<string | null> {
  try {
    const trimmed = (await readFile(filePath, 'utf-8')).trim()
    return trimmed.length > 0 ? trimmed : null
  } catch (error) {
    if (isMissingEntryError(error)) {
      return null
    }
    throw error
  }
}

export async function readFileStampComponent(filePath: string): Promise<StampComponent> {
  try {
    const stats = await stat(filePath)
    return {
      text: `${requireTimestampMs(stats.mtimeMs)}:${stats.size}`,
      timestampMs: stats.mtimeMs
    }
  } catch (error) {
    if (isMissingEntryError(error)) {
      return ABSENT
    }
    throw error
  }
}

export function readWorkingTreeComponent(filePath: string): Promise<StampComponent> {
  return readStatsComponent(filePath, stat)
}

async function readStatsComponent(
  filePath: string,
  readStats: (filePath: string) => Promise<Stats>
): Promise<StampComponent> {
  try {
    const stats = await readStats(filePath)
    // Inodes detect atomic replacement, but zero/unstable network-redirector values cannot improve the stamp.
    const inode = isUsableInode(stats.ino) ? String(stats.ino) : MISSING
    const mtimeMs = requireTimestampMs(stats.mtimeMs)
    // An in-place rewrite can preserve mtime, size and inode while changing ctime.
    const ctimeMs = requireTimestampMs(stats.ctimeMs)
    return {
      text: `${mtimeMs}:${ctimeMs}:${stats.size}:${inode}`,
      timestampMs: Math.max(mtimeMs, ctimeMs)
    }
  } catch (error) {
    if (isMissingEntryError(error)) {
      return ABSENT
    }
    throw error
  }
}

function isUsableInode(ino: unknown): boolean {
  return typeof ino === 'number' && Number.isFinite(ino) && ino !== 0
}

/** A filesystem (or a stub) that reports no usable timestamp cannot prove anything unchanged. */
function requireTimestampMs(timestampMs: unknown): number {
  if (typeof timestampMs !== 'number' || !Number.isFinite(timestampMs)) {
    throw new Error('stat reported no usable timestamp')
  }
  return timestampMs
}

function isMissingEntryError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}
