import { readFile, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { resolveGitMetadataPath } from '#shared/git/metadata/git-metadata-path'
import { parseGitdirMarkerPayload } from '#shared/git/metadata/gitdir-marker-payload'
import { isSafeGitRefName } from '#shared/git/status/git-status-upstream-ref'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import { recordCreatedWorktree } from './checkout-id'
import {
  areWorktreePathsEqual,
  gitListingDrivePathSpelling,
  resolveRegisteredWorktreePath
} from './worktree-path-comparison'

const LOOSE_REF_OID_PATTERN = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
// Keep the disk fast-path bounded so a hung mount falls back to Git quickly instead of pinning the libuv pool.
const DIRECT_DISK_DESCRIBE_DEADLINE_MS = 500

export async function withDeadline<T>(
  work: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<T> {
  // Observe rejections from `work` even if an early guard throws before awaiting the race.
  work.catch(() => {})
  throwIfSignalAborted(signal)
  if (timeoutMs <= 0) {
    throw new Error('deadline exceeded')
  }
  let timer: NodeJS.Timeout | undefined
  try {
    const raced = Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('deadline exceeded')), timeoutMs)
      })
    ])
    return await (signal ? waitForPromiseWithSignal(raced, signal) : raced)
  } finally {
    clearTimeout(timer)
  }
}

export async function canonicalizeLocalPath(pathValue: string): Promise<string> {
  try {
    return await realpath(pathValue)
  } catch {
    // Paths from another execution space may have no local inode.
    return pathValue
  }
}

export async function readCommonDirMarker(gitDir: string): Promise<string> {
  try {
    const pointer = await readFile(join(gitDir, 'commondir'), 'utf8')
    return resolveGitMetadataPath(gitDir, pointer) ?? gitDir
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
    return gitDir
  }
}

/** Git writes `commondir` once, when it adds the worktree. */
async function readCommondirMtimeNs(gitDir: string): Promise<bigint | undefined> {
  const file = await stat(join(gitDir, 'commondir'), { bigint: true }).catch(() => null)
  return file?.mtimeNs
}

/** Git and disk witnesses may differ through symlinks or WSL path spelling; accept any matching candidate. */
export async function isSameRepoCommonDir(
  createdCommonDir: string,
  candidates: readonly (string | undefined)[],
  timeoutMs?: number,
  signal?: AbortSignal
): Promise<boolean> {
  const present = candidates.filter((candidate): candidate is string => Boolean(candidate))
  if (present.some((candidate) => areWorktreePathsEqual(createdCommonDir, candidate))) {
    return true
  }
  const canonicalWork = Promise.all([createdCommonDir, ...present].map(canonicalizeLocalPath))
  const [canonicalCreated, ...canonicalCandidates] = await (timeoutMs !== undefined
    ? withDeadline(canonicalWork, timeoutMs, signal)
    : canonicalWork)
  return canonicalCandidates.some((candidate) => areWorktreePathsEqual(canonicalCreated, candidate))
}

/** Direct metadata read for a freshly created local linked worktree; avoids 4 Git spawns. */
export async function tryDescribeCreatedWorktreeFromDisk(
  repoPath: string,
  worktreePath: string,
  expectedRef: string,
  timeoutMs: number,
  readRepoCommonDirFromDisk: (repoPath: string, timeoutMs: number) => Promise<string | undefined>,
  signal?: AbortSignal
): Promise<GitWorktreeInfo | undefined> {
  throwIfSignalAborted(signal)
  if (!isSafeGitRefName(expectedRef) || expectedRef.includes('..')) {
    return undefined
  }
  const deadlineAt = Date.now() + Math.min(timeoutMs, DIRECT_DISK_DESCRIBE_DEADLINE_MS)
  const remainingMs = () => deadlineAt - Date.now()
  try {
    const dotGit = join(worktreePath, '.git')
    const dotGitStats = await withDeadline(stat(dotGit), remainingMs(), signal)
    if (dotGitStats.isDirectory()) {
      return undefined
    }
    const pointer = parseGitdirMarkerPayload(
      await withDeadline(readFile(dotGit, 'utf8'), remainingMs(), signal)
    )
    if (!pointer) {
      return undefined
    }
    const gitDir = resolveGitMetadataPath(worktreePath, pointer)
    if (!gitDir) {
      return undefined
    }
    // Keep at most 2 concurrent disk ops so a slow mount cannot saturate the 4-thread libuv pool.
    const [headRaw, createdCommonDir] = await Promise.all([
      withDeadline(readFile(join(gitDir, 'HEAD'), 'utf8'), remainingMs(), signal),
      withDeadline(readCommonDirMarker(gitDir), remainingMs(), signal)
    ])
    if (headRaw.trim() !== `ref: ${expectedRef}`) {
      return undefined
    }
    const [repoDiskCommonDir, backlink] = await Promise.all([
      withDeadline(readRepoCommonDirFromDisk(repoPath, remainingMs()), remainingMs(), signal),
      withDeadline(readFile(join(gitDir, 'gitdir'), 'utf8'), remainingMs(), signal)
    ])
    if (
      !repoDiskCommonDir ||
      !(await isSameRepoCommonDir(createdCommonDir, [repoDiskCommonDir], remainingMs(), signal))
    ) {
      return undefined
    }
    // Realpath worktreePath so symlinked workspace roots match Git's registered spelling.
    const canonicalWorktreeTopLevel = await withDeadline(
      realpath(worktreePath),
      remainingMs(),
      signal
    )
    const registeredPath = resolveRegisteredWorktreePath(
      backlink,
      gitDir,
      canonicalWorktreeTopLevel
    )
    const refPath = join(createdCommonDir, ...expectedRef.split('/'))
    const [headText, commondirMtimeNs] = await Promise.all([
      withDeadline(readFile(refPath, 'utf8'), remainingMs(), signal),
      withDeadline(readCommondirMtimeNs(gitDir), remainingMs(), signal).catch(() => undefined)
    ])
    const head = headText.trim()
    if (!LOOSE_REF_OID_PATTERN.test(head)) {
      return undefined
    }
    const path = gitListingDrivePathSpelling(registeredPath)
    const checkoutId =
      commondirMtimeNs !== undefined
        ? recordCreatedWorktree(repoPath, path, gitDir, commondirMtimeNs)
        : undefined
    return {
      path,
      head,
      branch: expectedRef,
      isBare: false,
      isMainWorktree: false,
      ...(checkoutId ? { checkoutId } : {})
    }
  } catch (error) {
    if (signal?.aborted) {
      throw error
    }
    return undefined
  }
}
