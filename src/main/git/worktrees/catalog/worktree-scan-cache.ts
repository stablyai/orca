import { stat } from 'node:fs/promises'
import { join } from 'node:path'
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
import { WORKTREE_LIST_TIMEOUT_MS, isNotGitRepositoryError } from '../worktree-operation-options'
import { resolveGitAdmissionTier } from '../../command-runner/admission/git-operation-executor'
import { withRepositoryGitCause } from '../../repository-git-cause'

// Coalesce raw `git worktree list --porcelain` across all scan kinds and per-caller AbortSignals.
const inFlightRawWorktreeGraphs = new Map<string, Promise<GitWorktreeInfo[]>>()
const worktreeScanGenerations = new Map<string, number>()

// Why: a registered plain folder is re-probed by every catalog poll, and each probe spawns a Git
// process that is guaranteed to fail (#58441). Only Git's definitive "not a git repository" answer is
// remembered; timeouts, spawn errors and other failures are never cached.
export const NON_REPO_WORKTREE_SCAN_TTL_MS = 10 * 60 * 1000
type NonRepoEntry = { error: unknown; expiresAt: number; repoPath: string }
const nonRepoWorktreeScans = new Map<string, NonRepoEntry>()

function nonRepoKey(
  canonicalRepo: string,
  repoPath: string,
  options: GitWorktreeExecOptions
): string {
  return `${canonicalRepo}\0${repoPath}\0${options.wslDistro ?? ''}`
}

/** Forget remembered non-repo answers for a path (repo registered, folder converted, scan bumped). */
export function clearNonRepoWorktreeScanMemo(repoPath: string): void {
  const canonicalRepo = canonicalWorktreePath(repoPath)
  const keyPrefix = `${canonicalRepo}\0`
  for (const key of nonRepoWorktreeScans.keys()) {
    if (key.startsWith(keyPrefix)) {
      nonRepoWorktreeScans.delete(key)
    }
  }
}

/** The remembered error while it is fresh and no `.git` entry has appeared since; otherwise null. */
async function readFreshNonRepoError(
  key: string,
  signal: AbortSignal | undefined
): Promise<{ error: unknown } | null> {
  const entry = nonRepoWorktreeScans.get(key)
  if (!entry) {
    return null
  }
  if (entry.expiresAt <= Date.now()) {
    nonRepoWorktreeScans.delete(key)
    return null
  }
  try {
    // A later `git init` (outside Orca) creates `.git` here; re-probe instead of waiting out the TTL.
    await waitForPromiseWithSignal(stat(join(entry.repoPath, '.git')), signal)
  } catch (err) {
    if (signal?.aborted) {
      throw err
    }
    if (
      (err as NodeJS.ErrnoException)?.code === 'ENOENT' &&
      nonRepoWorktreeScans.get(key) === entry
    ) {
      return { error: entry.error }
    }
  }
  if (nonRepoWorktreeScans.get(key) === entry) {
    nonRepoWorktreeScans.delete(key)
  }
  return null
}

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

function advanceInFlightWorktreeScanGeneration(repoPath: string): void {
  const canonicalRepo = canonicalWorktreePath(repoPath)
  // Retain generations only while a pre-mutation scan can still be joined.
  if (!hasInFlightWorktreeScanForRepo(canonicalRepo)) {
    return
  }
  worktreeScanGenerations.set(canonicalRepo, (worktreeScanGenerations.get(canonicalRepo) ?? 0) + 1)
}

export function bumpWorktreeScanGeneration(repoPath: string): void {
  clearNonRepoWorktreeScanMemo(repoPath)
  for (const listener of scanGenerationBumpListeners) {
    listener(repoPath)
  }
  advanceInFlightWorktreeScanGeneration(repoPath)
}

/** Fence in-flight raw scans (e.g. preparation-aware readers) without invalidating visible catalogs. */
export function bumpPreparationWorktreeScanGeneration(repoPath: string): void {
  advanceInFlightWorktreeScanGeneration(repoPath)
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
  nonRepoWorktreeScans.clear()
}

/**
 * Coalesce the underlying raw `git worktree list --porcelain` subprocess across lenient, strict,
 * graph, and catalog callers regardless of `includeCreatePreparations` or per-caller `AbortSignal`.
 * Callers with different timeout budgets or admission tiers stay in separate flights so a shorter
 * timeout never fails a longer-budget caller and interactive calls never wait behind background ones.
 */
async function readSharedRawWorktreeGraph(
  repoPath: string,
  options: GitWorktreeExecOptions
): Promise<GitWorktreeInfo[]> {
  if (options.signal?.aborted) {
    throw abortSignalReason(options.signal)
  }
  const canonicalRepo = canonicalWorktreePath(repoPath)
  // Why: a WSL-native path is not reliably stat-able from the host, so a stale `.git` check could
  // reuse an old answer after `git init` inside the distro. Those scans are never memoized.
  const negativeKey = options.wslDistro ? null : nonRepoKey(canonicalRepo, repoPath, options)
  if (negativeKey && nonRepoWorktreeScans.has(negativeKey)) {
    const cached = await readFreshNonRepoError(negativeKey, options.signal)
    if (cached) {
      throw cached.error
    }
  }
  return readSharedRawWorktreeGraphUncached(repoPath, options, canonicalRepo, negativeKey)
}

function readSharedRawWorktreeGraphUncached(
  repoPath: string,
  options: GitWorktreeExecOptions,
  canonicalRepo: string,
  negativeKey: string | null
): Promise<GitWorktreeInfo[]> {
  const generation = worktreeScanGenerations.get(canonicalRepo) ?? 0
  const admissionTier = resolveGitAdmissionTier(options.admissionTier)
  const effectiveTimeout = options.timeout ?? WORKTREE_LIST_TIMEOUT_MS
  // Strip per-caller signals so one caller aborting never cancels or splits the shared Git scan.
  // Rows are translated against the creator's repoPath spelling (WSL UNC prefix), so spellings stay
  // separate; the canonical prefix keeps generation fencing shared across them.
  const key = `${canonicalRepo}\0${repoPath}\0${options.wslDistro ?? ''}\0${generation}\0${admissionTier}\0${effectiveTimeout}`
  let scan = inFlightRawWorktreeGraphs.get(key)
  if (!scan) {
    const sharedOptions: GitWorktreeExecOptions = {
      ...(options.wslDistro !== undefined ? { wslDistro: options.wslDistro } : {}),
      ...(options.admissionTier !== undefined ? { admissionTier: options.admissionTier } : {}),
      // Keep darwin removal flows' worker-thread spawn; it changes only where uv_spawn runs.
      ...(options.spawnOnWorkerThread ? { spawnOnWorkerThread: true } : {}),
      timeout: effectiveTimeout
    }
    const created = withRepositoryGitCause(
      repoPath,
      sharedOptions,
      { family: 'catalog', reason: 'worktree-scan', cache: 'miss' },
      () => readTranslatedWorktreeGraph(repoPath, sharedOptions)
    )
      .catch((error: unknown) => {
        // A mutation that bumped the generation mid-scan may have changed the answer; skip memoizing.
        if (
          negativeKey &&
          isNotGitRepositoryError(error) &&
          (worktreeScanGenerations.get(canonicalRepo) ?? 0) === generation
        ) {
          nonRepoWorktreeScans.set(negativeKey, {
            error,
            repoPath,
            expiresAt: Date.now() + NON_REPO_WORKTREE_SCAN_TTL_MS
          })
        }
        throw error
      })
      .finally(() => {
        if (inFlightRawWorktreeGraphs.get(key) === created) {
          inFlightRawWorktreeGraphs.delete(key)
        }
        pruneWorktreeScanGeneration(canonicalRepo)
      })
    inFlightRawWorktreeGraphs.set(key, created)
    scan = created
  }
  return options.signal ? waitForPromiseWithSignal(scan, options.signal) : scan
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

/** Coalesce strict visible graph reads without per-worktree sparse-checkout probes. */
export async function listVisibleWorktreeGraphSharedStrict(
  repoPath: string,
  options: GitWorktreeExecOptions = {}
): Promise<GitWorktreeInfo[]> {
  const worktrees = await readSharedRawWorktreeGraph(repoPath, options)
  throwIfSignalAborted(options.signal)
  return filterVisibleWorktrees(worktrees, options)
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
