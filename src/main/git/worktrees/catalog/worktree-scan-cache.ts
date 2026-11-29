import { readTranslatedWorktreeGraph } from './worktree-list-reader'
import {
  abortSignalReason,
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import { isWorktreeCreatePreparation } from '../../../../shared/worktree/creation/create-preparation'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { annotateSparseCheckoutStatus, isTrueEmptyWorktreeListing } from './worktree-listing'
import { canonicalWorktreePath } from './worktree-path-comparison'
import type { GitWorktreeExecOptions } from '../worktree-operation-options'
import { WORKTREE_LIST_TIMEOUT_MS } from '../worktree-operation-options'
import { resolveGitAdmissionTier } from '../../command-runner/admission/git-operation-executor'
import { withRepositoryGitCause } from '../../repository-git-cause'

// Coalesce raw `git worktree list --porcelain` across all scan kinds and per-caller AbortSignals.
const inFlightRawWorktreeGraphs = new Map<string, Promise<GitWorktreeInfo[]>>()
const worktreeScanGenerations = new Map<string, number>()

function hasInFlightWorktreeScanForRepo(canonicalRepoPath: string): boolean {
  const keyPrefix = `${canonicalRepoPath}\0`
  for (const key of inFlightRawWorktreeGraphs.keys()) {
    if (key.startsWith(keyPrefix)) {
      return true
    }
  }
  return false
}

const scanGenerationBumpListeners = new Set<(repoPath: string) => void>()

/** Settled catalog owners outlive in-flight scans, so mutations must reach them too. */
export function onWorktreeScanGenerationBump(listener: (repoPath: string) => void): void {
  scanGenerationBumpListeners.add(listener)
}

export function bumpWorktreeScanGeneration(repoPath: string): void {
  for (const listener of scanGenerationBumpListeners) {
    listener(repoPath)
  }
  const canonicalRepo = canonicalWorktreePath(repoPath)
  // Retain generations only while a pre-mutation scan can still be joined.
  if (!hasInFlightWorktreeScanForRepo(canonicalRepo)) {
    return
  }
  worktreeScanGenerations.set(canonicalRepo, (worktreeScanGenerations.get(canonicalRepo) ?? 0) + 1)
}

function pruneWorktreeScanGeneration(canonicalRepo: string): void {
  // Avoid cross-generation scans on ordinary settlement.
  if (!worktreeScanGenerations.has(canonicalRepo)) {
    return
  }
  if (!hasInFlightWorktreeScanForRepo(canonicalRepo)) {
    worktreeScanGenerations.delete(canonicalRepo)
  }
}

export function _resetWorktreeScanCacheForTests(): void {
  inFlightRawWorktreeGraphs.clear()
  worktreeScanGenerations.clear()
}

function withCallerTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(
          Object.assign(new Error(`git worktree list timed out after ${timeoutMs}ms`), {
            code: 'ETIMEDOUT'
          })
        )
      }, timeoutMs)
      timer.unref?.()
    })
  ]).finally(() => {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  })
}

/**
 * Coalesce the underlying raw `git worktree list --porcelain` subprocess across lenient, strict,
 * graph, and catalog callers regardless of `includeCreatePreparations` or per-caller `AbortSignal`.
 * Each caller still observes its own abort signal, shorter custom timeout, filter, and error contract.
 */
function readSharedRawWorktreeGraph(
  repoPath: string,
  options: GitWorktreeExecOptions
): Promise<GitWorktreeInfo[]> {
  if (options.signal?.aborted) {
    return Promise.reject(abortSignalReason(options.signal))
  }
  const canonicalRepo = canonicalWorktreePath(repoPath)
  const generation = worktreeScanGenerations.get(canonicalRepo) ?? 0
  const admissionTier = resolveGitAdmissionTier(options.admissionTier)
  const sharedTimeout = Math.max(
    options.timeout ?? WORKTREE_LIST_TIMEOUT_MS,
    WORKTREE_LIST_TIMEOUT_MS
  )
  // Separate admission tiers so interactive callers never wait behind background scans;
  // strip per-caller signals so one caller aborting never cancels or splits the shared Git scan.
  const key = `${canonicalRepo}\0${options.wslDistro ?? ''}\0${generation}\0${admissionTier}`
  let scan = inFlightRawWorktreeGraphs.get(key)
  if (!scan) {
    const sharedOptions: GitWorktreeExecOptions = {
      ...(options.wslDistro !== undefined ? { wslDistro: options.wslDistro } : {}),
      ...(options.admissionTier !== undefined ? { admissionTier: options.admissionTier } : {}),
      timeout: sharedTimeout
    }
    const created = withRepositoryGitCause(
      repoPath,
      sharedOptions,
      { family: 'catalog', reason: 'worktree-scan', cache: 'miss' },
      () => readTranslatedWorktreeGraph(repoPath, sharedOptions)
    ).finally(() => {
      if (inFlightRawWorktreeGraphs.get(key) === created) {
        inFlightRawWorktreeGraphs.delete(key)
      }
      pruneWorktreeScanGeneration(canonicalRepo)
    })
    inFlightRawWorktreeGraphs.set(key, created)
    scan = created
  }
  let awaited = options.signal ? waitForPromiseWithSignal(scan, options.signal) : scan
  if (options.timeout !== undefined && options.timeout < sharedTimeout) {
    awaited = withCallerTimeout(awaited, options.timeout)
  }
  return awaited
}

function filterVisibleWorktrees(
  worktrees: GitWorktreeInfo[],
  options: GitWorktreeExecOptions
): GitWorktreeInfo[] {
  return options.includeCreatePreparations
    ? worktrees
    : worktrees.filter((worktree) => !isWorktreeCreatePreparation(worktree))
}

/** Git failures return []; matching callers coalesce, while different cancellation scopes stay isolated. */
export async function listWorktrees(
  repoPath: string,
  options: GitWorktreeExecOptions = {}
): Promise<GitWorktreeInfo[]> {
  const worktrees = await listWorktreeGraph(repoPath, options)
  throwIfSignalAborted(options.signal)
  return annotateSparseCheckoutStatus(repoPath, worktrees, options)
}

/** Skip sparse probes while retaining generation fencing and cancellation-scope isolation. */
export async function listWorktreeGraph(
  repoPath: string,
  options: GitWorktreeExecOptions = {}
): Promise<GitWorktreeInfo[]> {
  try {
    const worktrees = await readSharedRawWorktreeGraph(repoPath, options)
    return filterVisibleWorktrees(worktrees, options)
  } catch (err) {
    if (options.signal?.aborted) {
      throw err
    }
    if (await isTrueEmptyWorktreeListing(repoPath, err)) {
      return []
    }
    console.warn(`[git/worktree] listWorktreeGraph failed for ${repoPath}:`, err)
    return []
  }
}

/** Coalesce strict reads separately so Git failures still reject. */
export async function listWorktreesSharedStrict(
  repoPath: string,
  options: GitWorktreeExecOptions = {}
): Promise<GitWorktreeInfo[]> {
  const worktrees = await readSharedRawWorktreeGraph(repoPath, options)
  throwIfSignalAborted(options.signal)
  return annotateSparseCheckoutStatus(repoPath, filterVisibleWorktrees(worktrees, options), options)
}

/** Isolate scans that reject failures but return [] for confirmed missing/non-repos. */
export async function listWorktreesSharedStrictAllowingTrueEmpty(
  repoPath: string,
  options: GitWorktreeExecOptions = {}
): Promise<GitWorktreeInfo[]> {
  try {
    return await listWorktreesSharedStrict(repoPath, options)
  } catch (err) {
    if (options.signal?.aborted) {
      throw err
    }
    if (await isTrueEmptyWorktreeListing(repoPath, err)) {
      return []
    }
    throw err
  }
}

/** Strict authority includes every registration, without preparation filtering or sparse probes. */
export function listWorktreeGraphSharedStrict(
  repoPath: string,
  options: GitWorktreeExecOptions = {}
): Promise<GitWorktreeInfo[]> {
  return readSharedRawWorktreeGraph(repoPath, options)
}
