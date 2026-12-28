import {
  decodeLegacyQuickOpenInventory,
  pruneLegacyInventoryCache
} from './runtime-legacy-inventory-budget'
import { quickOpenRecentCandidateSet } from '../../../../../shared/quick-open/quick-open-recent-candidates'
import { quickOpenCandidateMatcher } from '../../../../../shared/quick-open/quick-open-listing-path-filter'
import { worktreeHostFoldsUnicodeSpellings } from '../../hosts/platform/worktree-host-folds-unicode-spellings'
import type { RuntimeFileListResult } from '../../../../../shared/file-listing/runtime-file-list'
import {
  buildExcludePathPrefixes,
  shouldExcludeQuickOpenRelPath
} from '../../../../../shared/quick-open/quick-open-filter'
import { QuickOpenPathRanker } from '../../../../../shared/quick-open/quick-open-path-search'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { createRuntimeRpcAbortError } from '../../rpc/calls/abortable-runtime-environment-call'
import { getRuntimeEnvironmentRevision } from '../../rpc/environment-revisions/runtime-environment-revision'
import { MAX_TIMER_DELAY_MS } from '../../../../../shared/concurrency/timer-delay'

const CACHE_LIMIT = 8
const CACHE_TTL_MS = 30_000

type EnvironmentTarget = Extract<RuntimeClientTarget, { kind: 'environment' }>
type CacheEntry = {
  expiresAt: number
  load: Promise<RuntimeFileListResult>
  controller: AbortController
  activeConsumers: number
  settled: boolean
  retainedBytes: number
}

const inventoryCache = new Map<string, CacheEntry>()
let expiryTimer: ReturnType<typeof setTimeout> | null = null
let expiryTimerDeadline = Number.POSITIVE_INFINITY

function scheduleInventoryExpiry(): void {
  if (inventoryCache.size === 0) {
    return
  }
  let deadline = Number.POSITIVE_INFINITY
  for (const entry of inventoryCache.values()) {
    if (entry.settled) {
      deadline = Math.min(deadline, entry.expiresAt)
    }
  }
  if (!Number.isFinite(deadline) || (expiryTimer !== null && deadline >= expiryTimerDeadline)) {
    return
  }
  if (expiryTimer !== null) {
    clearTimeout(expiryTimer)
  }
  const now = Date.now()
  const delay = Math.min(MAX_TIMER_DELAY_MS, Math.max(0, deadline - now))
  expiryTimerDeadline = now + delay
  expiryTimer = setTimeout(() => {
    expiryTimer = null
    expiryTimerDeadline = Number.POSITIVE_INFINITY
    const now = Date.now()
    for (const [key, entry] of inventoryCache) {
      if (entry.settled && entry.expiresAt <= now) {
        inventoryCache.delete(key)
      }
    }
    scheduleInventoryExpiry()
  }, delay)
}

function cacheKey(
  target: EnvironmentTarget,
  worktreeSelector: string,
  worktreePath: string | null | undefined,
  scopedFallback = false
): string {
  return JSON.stringify([
    target.environmentId,
    getRuntimeEnvironmentRevision(target.environmentId) ?? 'unknown',
    worktreeSelector,
    worktreePath ?? null,
    scopedFallback
  ])
}

export function clearLegacyQuickOpenInventoryCacheForTests(): void {
  if (expiryTimer !== null) {
    clearTimeout(expiryTimer)
    expiryTimer = null
    expiryTimerDeadline = Number.POSITIVE_INFINITY
  }
  inventoryCache.clear()
}

export function hasCachedLegacyQuickOpenInventory(
  target: EnvironmentTarget,
  worktreeSelector: string,
  worktreePath: string | null | undefined
): boolean {
  const entry = inventoryCache.get(cacheKey(target, worktreeSelector, worktreePath))
  return entry !== undefined && entry.expiresAt > Date.now()
}

export function invalidateLegacyQuickOpenInventory(
  target: EnvironmentTarget,
  worktreeSelector: string,
  worktreePath: string | null | undefined
): void {
  inventoryCache.delete(cacheKey(target, worktreeSelector, worktreePath))
  inventoryCache.delete(cacheKey(target, worktreeSelector, worktreePath, true))
}

async function loadLegacyQuickOpenInventory(
  target: EnvironmentTarget,
  worktreeSelector: string,
  worktreePath: string | null | undefined,
  signal?: AbortSignal,
  refreshSettled = false,
  scopedFallback = false
): Promise<RuntimeFileListResult> {
  const key = cacheKey(target, worktreeSelector, worktreePath, scopedFallback)
  const now = Date.now()
  const expectedEnvironmentPairingRevision = getRuntimeEnvironmentRevision(target.environmentId)
  const cached = inventoryCache.get(key)
  if (cached && cached.expiresAt > now && !(refreshSettled && cached.settled)) {
    inventoryCache.delete(key)
    inventoryCache.set(key, cached)
    return awaitLegacyInventoryLoad(cached, signal)
  }
  inventoryCache.delete(key)

  let entry: CacheEntry
  const controller = new AbortController()
  if (signal?.aborted) {
    controller.abort()
  }
  // Share one inventory request; abort it only after every caller detaches.
  const load = callRuntimeRpc<unknown>(
    target,
    'files.list',
    { worktree: worktreeSelector },
    {
      timeoutMs: 15_000,
      ...(signal === undefined ? {} : { signal: controller.signal }),
      expectedEnvironmentPairingRevision
    }
  )
    .then((value) => {
      const { result, retainedBytes } = decodeLegacyQuickOpenInventory(value)
      entry.retainedBytes = retainedBytes
      pruneLegacyInventoryCache(inventoryCache, CACHE_LIMIT)
      entry.settled = true
      entry.expiresAt = Date.now() + CACHE_TTL_MS
      scheduleInventoryExpiry()
      return result
    })
    .catch((error) => {
      entry.settled = true
      if (inventoryCache.get(key) === entry) {
        inventoryCache.delete(key)
      }
      throw error
    })
  entry = {
    expiresAt: now + CACHE_TTL_MS,
    load,
    controller,
    activeConsumers: 0,
    settled: false,
    retainedBytes: 0
  }
  inventoryCache.set(key, entry)
  scheduleInventoryExpiry()
  pruneLegacyInventoryCache(inventoryCache, CACHE_LIMIT)
  return awaitLegacyInventoryLoad(entry, signal)
}

async function awaitLegacyInventoryLoad(
  entry: CacheEntry,
  signal?: AbortSignal
): Promise<RuntimeFileListResult> {
  if (signal?.aborted) {
    throw createRuntimeRpcAbortError()
  }
  entry.activeConsumers += 1
  let released = false
  const release = (): void => {
    if (released) {
      return
    }
    released = true
    entry.activeConsumers -= 1
    if (entry.activeConsumers === 0 && !entry.settled) {
      entry.expiresAt = 0
      for (const [key, cached] of inventoryCache) {
        if (cached === entry) {
          inventoryCache.delete(key)
          break
        }
      }
      entry.controller.abort()
    }
  }
  if (!signal) {
    return entry.load.finally(release)
  }
  return new Promise<RuntimeFileListResult>((resolve, reject) => {
    const onAbort = (): void => {
      release()
      reject(createRuntimeRpcAbortError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    entry.load.then(
      (result) => {
        signal.removeEventListener('abort', onAbort)
        release()
        resolve(result)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        release()
        reject(error)
      }
    )
  })
}

export async function searchLegacyQuickOpenInventory(args: {
  target: EnvironmentTarget
  worktreeSelector: string
  query: string
  limit: number
  worktreePath: string | null | undefined
  excludePaths: string[] | undefined
  scopePath?: string
  /** Set when the host still serves `files.searchPaths`, so this list must not replace it. */
  scopedFallback?: boolean
  signal?: AbortSignal
}): Promise<{ files: string[]; truncated: boolean }> {
  const result = await loadLegacyQuickOpenInventory(
    args.target,
    args.worktreeSelector,
    args.worktreePath,
    args.signal,
    false,
    args.scopedFallback
  )
  const excludePrefixes = buildExcludePathPrefixes(
    args.worktreePath ?? result.rootPath,
    args.excludePaths
  )
  const ranker = new QuickOpenPathRanker(args.query, args.limit)
  const scopePrefix = args.scopePath ? `${args.scopePath}/` : ''
  for (const entry of result.files) {
    if (!entry.relativePath.startsWith(scopePrefix)) {
      continue
    }
    if (!shouldExcludeQuickOpenRelPath(entry.relativePath, excludePrefixes)) {
      ranker.consider(entry.relativePath)
    }
  }
  const matches = ranker.result()
  return {
    files: matches.paths,
    truncated: result.truncated || matches.totalCount > args.limit
  }
}

export async function validateLegacyQuickOpenRecentCandidates(args: {
  target: EnvironmentTarget
  worktreeId: string
  worktreePath: string | null | undefined
  excludePaths: string[] | undefined
  candidatePaths: string[]
  signal?: AbortSignal
}): Promise<string[]> {
  const result = await loadLegacyQuickOpenInventory(
    args.target,
    toRuntimeWorktreeSelector(args.worktreeId),
    args.worktreePath,
    args.signal,
    true
  )
  if (result.truncated) {
    throw new Error('Update the remote host to check recent files beyond its inventory limit.')
  }
  const isCandidate = quickOpenCandidateMatcher(
    quickOpenRecentCandidateSet(args.candidatePaths),
    // The files live on the workspace's host, which is an SSH target when the server reaches one.
    {
      foldsUnicodeSpellings: worktreeHostFoldsUnicodeSpellings(
        args.worktreeId,
        args.worktreePath ?? null
      )
    }
  )
  const excluded = buildExcludePathPrefixes(args.worktreePath ?? result.rootPath, args.excludePaths)
  return result.files
    .filter(
      (entry) =>
        isCandidate(entry.relativePath) &&
        !shouldExcludeQuickOpenRelPath(entry.relativePath, excluded)
    )
    .map((entry) => entry.relativePath)
}
