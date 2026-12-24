import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { resolveGitMetadataPath } from '../../../../shared/git/metadata/git-metadata-path'
import { parseGitdirMarkerPayload } from '../../../../shared/git/metadata/gitdir-marker-payload'
import { isWorktreeCreatePreparation } from '../../../../shared/worktree/creation/create-preparation'
import { isIncompleteChildOutput } from '../../../../shared/process-streams/bounded-child-output-drain'
import { toWslExecutionSpace, wslDistroForCommand } from '../../../../shared/file-access/wsl-paths'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import {
  isSameRepoCommonDir,
  readCommonDirMarker,
  tryDescribeCreatedWorktreeFromDisk,
  withDeadline
} from './created-worktree-disk-probe'
import {
  readCheckedOutBranchRef,
  readRepoCommonDirFromGit,
  readRepoLocation,
  readTranslatedWorktreeGraph,
  readWorktreeHeadOid
} from './worktree-list-reader'
import type { GitWorktreeExecOptions } from '../worktree-operation-options'
import {
  WORKTREE_LIST_TIMEOUT_MS,
  getErrorCode,
  isNotGitRepositoryError,
  normalizeLocalBranchRef
} from '../worktree-operation-options'
import { resolveRegisteredWorktreePath, translateWorktreePath } from './worktree-path-comparison'
import { detectSparseCheckoutCached } from '../sparse-checkout/worktree-sparse-checkout-cache'
import { isRepoSparseCheckoutDisabled } from '../sparse-checkout/worktree-sparse-state'
import { BACKGROUND_WORKTREE_FS_CONCURRENCY } from '../../../lib/worktree-background-fs-semaphore'

const SPARSE_CHECKOUT_DETECTION_CONCURRENCY = BACKGROUND_WORKTREE_FS_CONCURRENCY

export async function listWorktreeGraph(
  repoPath: string,
  options: GitWorktreeExecOptions = {}
): Promise<GitWorktreeInfo[]> {
  try {
    const worktrees = await readTranslatedWorktreeGraph(repoPath, options)
    return options.includeCreatePreparations
      ? worktrees
      : worktrees.filter((worktree) => !isWorktreeCreatePreparation(worktree))
  } catch (err) {
    if (await isTrueEmptyWorktreeListing(repoPath, err)) {
      return []
    }
    console.warn(`[git/worktree] listWorktreeGraph failed for ${repoPath}:`, err)
    return []
  }
}

export async function listWorktreesUnshared(
  repoPath: string,
  options: GitWorktreeExecOptions = {}
): Promise<GitWorktreeInfo[]> {
  try {
    const worktrees = await readTranslatedWorktreeGraph(repoPath, options)
    const visibleWorktrees = options.includeCreatePreparations
      ? worktrees
      : worktrees.filter((worktree) => !isWorktreeCreatePreparation(worktree))
    return await annotateSparseCheckoutStatus(repoPath, visibleWorktrees, options)
  } catch (err) {
    if (await isTrueEmptyWorktreeListing(repoPath, err)) {
      return []
    }
    console.warn(`[git/worktree] listWorktrees failed for ${repoPath}:`, err)
    return []
  }
}

/** Only a missing path or confirmed non-repo permits an authoritative empty listing. */
export async function isTrueEmptyWorktreeListing(repoPath: string, err: unknown): Promise<boolean> {
  if (getErrorCode(err) === 'ENOENT') {
    try {
      await stat(repoPath)
    } catch (statErr) {
      if (getErrorCode(statErr) === 'ENOENT') {
        console.warn(`[git/worktree] repo path missing; skipping worktree list: ${repoPath}`)
        return true
      }
    }
  }
  return isNotGitRepositoryError(err)
}

/** Fresh, uncoalesced strict listing of the visible worktree graph without sparse-checkout probes. */
export async function listWorktreesStrict(
  repoPath: string,
  options: GitWorktreeExecOptions = {}
): Promise<GitWorktreeInfo[]> {
  let worktrees: GitWorktreeInfo[]
  try {
    worktrees = await readTranslatedWorktreeGraph(repoPath, options)
  } catch (error) {
    // A surviving pipe writer can withhold EOF after Git exits; a retry gets fresh pipes.
    if (!isIncompleteChildOutput(error) || options.signal?.aborted) {
      throw error
    }
    worktrees = await readTranslatedWorktreeGraph(repoPath, options)
  }
  return options.includeCreatePreparations
    ? worktrees
    : worktrees.filter((worktree) => !isWorktreeCreatePreparation(worktree))
}

export async function annotateSparseCheckoutStatus(
  repoPath: string,
  worktrees: GitWorktreeInfo[],
  options: GitWorktreeExecOptions = {}
): Promise<GitWorktreeInfo[]> {
  if (worktrees.length === 0) {
    return []
  }
  throwIfSignalAborted(options.signal)
  if (
    worktrees.length > 1 &&
    (await waitForPromiseWithSignal(
      isRepoSparseCheckoutDisabled(repoPath, options),
      options.signal
    ))
  ) {
    throwIfSignalAborted(options.signal)
    return [...worktrees]
  }
  const annotated = [...worktrees]
  let nextIndex = 0

  async function detectNext(): Promise<void> {
    while (nextIndex < worktrees.length) {
      throwIfSignalAborted(options.signal)
      const index = nextIndex
      nextIndex += 1
      const worktree = worktrees[index]
      if (!worktree || worktree.isBare || worktree.isSparse) {
        continue
      }
      const isSparse = await detectSparseCheckoutCached(repoPath, worktree.path, options)
      throwIfSignalAborted(options.signal)
      if (isSparse) {
        annotated[index] = { ...worktree, isSparse }
      }
    }
  }

  const workerCount = Math.min(SPARSE_CHECKOUT_DETECTION_CONCURRENCY, worktrees.length)
  await waitForPromiseWithSignal(
    Promise.all(Array.from({ length: workerCount }, () => detectNext())),
    options.signal
  )
  throwIfSignalAborted(options.signal)
  return annotated
}

/** Bound the disk witness on hung mounts; absent .git returns undefined, other read failures reject. */
async function readRepoCommonDirFromDisk(
  repoPath: string,
  timeoutMs: number
): Promise<string | undefined> {
  const dotGit = join(repoPath, '.git')
  try {
    const commonDir = await withDeadline(resolveRepoCommonDirFromDisk(repoPath, dotGit), timeoutMs)
    return commonDir ? toWslExecutionSpace(commonDir) : undefined
  } catch (error) {
    // A bare repo has no `.git`; do not fabricate a candidate for it.
    if (isDefinitiveAbsence(error)) {
      return undefined
    }
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`repo common dir unverifiable: could not read ${dotGit}: ${reason}`, {
      cause: error
    })
  }
}

async function resolveRepoCommonDirFromDisk(
  repoPath: string,
  dotGit: string
): Promise<string | undefined> {
  // The general metadata resolvers are intentionally best effort; a witness must preserve read failures.
  const dotGitStats = await stat(dotGit)
  let gitDir = dotGit
  if (!dotGitStats.isDirectory()) {
    const pointer = parseGitdirMarkerPayload(await readFile(dotGit, 'utf8'))
    if (!pointer) {
      return undefined
    }
    gitDir = resolveGitMetadataPath(repoPath, pointer) ?? dotGit
    await assertGitDirIsDirectory(gitDir)
  }

  return readCommonDirMarker(gitDir)
}

/** Reject unreadable marker targets before commondir absence can be mistaken for a bare repo. */
async function assertGitDirIsDirectory(gitDir: string): Promise<void> {
  let gitDirStats
  try {
    gitDirStats = await stat(gitDir)
  } catch (error) {
    // Hide this errno from the outer missing-.git check.
    throw new Error(`gitdir marker target unreadable: ${gitDir}`, { cause: error })
  }
  if (!gitDirStats.isDirectory()) {
    throw new Error(`gitdir marker target is not a directory: ${gitDir}`)
  }
}

async function readRegisteredWorktreePath(
  gitDir: string,
  topLevel: string,
  timeoutMs: number
): Promise<string> {
  try {
    const backlink = await withDeadline(readFile(join(gitDir, 'gitdir'), 'utf8'), timeoutMs)
    return resolveRegisteredWorktreePath(backlink, gitDir, topLevel)
  } catch {
    return topLevel
  }
}

/** Recover an omitted listing row only when Git confirms the expected branch, HEAD and repo object store. */
export async function describeCreatedWorktree(
  repoPath: string,
  worktreePath: string,
  branch: string,
  options: GitWorktreeExecOptions = {}
): Promise<GitWorktreeInfo | undefined> {
  const expectedRef = `refs/heads/${normalizeLocalBranchRef(branch)}`
  // Bound Git recovery separately; filesystem canonicalization remains best effort.
  const timeoutMs = options.timeout ?? WORKTREE_LIST_TIMEOUT_MS
  if (
    !wslDistroForCommand(worktreePath, options.wslDistro) &&
    !wslDistroForCommand(repoPath, options.wslDistro)
  ) {
    const direct = await tryDescribeCreatedWorktreeFromDisk(
      repoPath,
      worktreePath,
      expectedRef,
      timeoutMs,
      readRepoCommonDirFromDisk,
      options.signal
    )
    if (direct) {
      const [described] = await annotateSparseCheckoutStatus(repoPath, [direct], options)
      return described
    }
  }
  const deadlined: GitWorktreeExecOptions = { ...options, timeout: timeoutMs }
  const [created, repoGitCommonDir, checkedOutRef, head] = await Promise.all([
    readRepoLocation(worktreePath, toWslExecutionSpace(worktreePath), deadlined),
    readRepoCommonDirFromGit(repoPath, deadlined),
    readCheckedOutBranchRef(worktreePath, deadlined),
    readWorktreeHeadOid(worktreePath, deadlined)
  ])
  if (!created || checkedOutRef !== expectedRef || !head) {
    return undefined
  }
  if (
    !(await isSameRepoCommonDir(created.commonDir, [repoGitCommonDir], timeoutMs, options.signal))
  ) {
    // Defer disk witnesses: a hung mount can pin a threadpool thread even after the deadline.
    const repoDiskCommonDir = await readRepoCommonDirFromDisk(repoPath, timeoutMs)
    if (
      !(await isSameRepoCommonDir(
        created.commonDir,
        [repoDiskCommonDir],
        timeoutMs,
        options.signal
      ))
    ) {
      return undefined
    }
  }
  const registeredPath = await readRegisteredWorktreePath(
    created.gitDir,
    created.topLevel,
    timeoutMs
  )
  const [described] = await annotateSparseCheckoutStatus(
    repoPath,
    [
      {
        path: translateWorktreePath(registeredPath, repoPath, options),
        head,
        branch: expectedRef,
        isBare: false,
        isMainWorktree: false
      }
    ],
    options
  )
  return described
}
