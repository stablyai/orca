import { readFile, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { resolveGitMetadataPath } from '../../../../shared/git/metadata/git-metadata-path'
import { parseGitdirMarkerPayload } from '../../../../shared/git/metadata/gitdir-marker-payload'
import { isSafeGitRefName } from '../../../../shared/git/status/git-status-upstream-ref'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { areWorktreePathsEqual, resolveRegisteredWorktreePath } from './worktree-path-comparison'

const LOOSE_REF_OID_PATTERN = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
// Keep the disk fast-path bounded so a hung mount falls back to Git quickly instead of pinning the libuv pool.
const DIRECT_DISK_DESCRIBE_DEADLINE_MS = 500

export async function withDeadline<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('deadline exceeded')), timeoutMs)
      })
    ])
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

/** Git and disk witnesses may differ through symlinks or WSL path spelling; accept any matching candidate. */
export async function isSameRepoCommonDir(
  createdCommonDir: string,
  candidates: readonly (string | undefined)[]
): Promise<boolean> {
  const present = candidates.filter((candidate): candidate is string => Boolean(candidate))
  if (present.some((candidate) => areWorktreePathsEqual(createdCommonDir, candidate))) {
    return true
  }
  const [canonicalCreated, ...canonicalCandidates] = await Promise.all(
    [createdCommonDir, ...present].map(canonicalizeLocalPath)
  )
  return canonicalCandidates.some((candidate) => areWorktreePathsEqual(canonicalCreated, candidate))
}

/** Direct metadata read for a freshly created local linked worktree; avoids 4 Git spawns. */
export async function tryDescribeCreatedWorktreeFromDisk(
  repoPath: string,
  worktreePath: string,
  expectedRef: string,
  timeoutMs: number,
  readRepoCommonDirFromDisk: (repoPath: string, timeoutMs: number) => Promise<string | undefined>
): Promise<GitWorktreeInfo | undefined> {
  if (!isSafeGitRefName(expectedRef) || expectedRef.includes('..')) {
    return undefined
  }
  const fastTimeoutMs = Math.min(timeoutMs, DIRECT_DISK_DESCRIBE_DEADLINE_MS)
  try {
    const dotGit = join(worktreePath, '.git')
    const dotGitStats = await withDeadline(stat(dotGit), fastTimeoutMs)
    if (dotGitStats.isDirectory()) {
      return undefined
    }
    const pointer = parseGitdirMarkerPayload(
      await withDeadline(readFile(dotGit, 'utf8'), fastTimeoutMs)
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
      withDeadline(readFile(join(gitDir, 'HEAD'), 'utf8'), fastTimeoutMs),
      withDeadline(readCommonDirMarker(gitDir), fastTimeoutMs)
    ])
    if (headRaw.trim() !== `ref: ${expectedRef}`) {
      return undefined
    }
    const [repoDiskCommonDir, backlink] = await Promise.all([
      readRepoCommonDirFromDisk(repoPath, fastTimeoutMs),
      withDeadline(readFile(join(gitDir, 'gitdir'), 'utf8'), fastTimeoutMs)
    ])
    if (!repoDiskCommonDir || !(await isSameRepoCommonDir(createdCommonDir, [repoDiskCommonDir]))) {
      return undefined
    }
    // Realpath worktreePath so symlinked workspace roots match Git's registered spelling.
    const canonicalWorktreeTopLevel = await withDeadline(realpath(worktreePath), fastTimeoutMs)
    const registeredPath = resolveRegisteredWorktreePath(
      backlink,
      gitDir,
      canonicalWorktreeTopLevel
    )
    const refPath = join(createdCommonDir, ...expectedRef.split('/'))
    const head = (await withDeadline(readFile(refPath, 'utf8'), fastTimeoutMs)).trim()
    if (!LOOSE_REF_OID_PATTERN.test(head)) {
      return undefined
    }
    return {
      path: registeredPath,
      head,
      branch: expectedRef,
      isBare: false,
      isMainWorktree: false
    }
  } catch {
    return undefined
  }
}
