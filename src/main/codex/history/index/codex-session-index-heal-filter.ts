import { dirname, join } from 'node:path'
import { rolloutTwinPath } from '../rollouts/codex-rollout-compressed-twin'
import {
  checkCodexInternalSourceRollout,
  type CodexRolloutInternalSourceCheck
} from '../rollouts/codex-rollout-session-meta'
import {
  getHealRetryTime,
  parseRetryRollout,
  type CodexSessionIndexHealState
} from './codex-session-index-heal-retry-state'
import type { PendingHealThread } from './codex-session-index-heal-state'
import type { CodexStateDbIndexedThreadsResult } from './codex-state-db'
import { readCodexStateDbIndexedThreadsOffMain } from './codex-state-db-off-main'

const INTERNAL_SOURCE_CHECK_CONCURRENCY = 16
const ROLLOUT_DATE_PREFIX = /^(\d{4})-(\d{2})-(\d{2})/
const MAX_KNOWN_INTERNAL_THREADS = 50_000
// Rollout session_meta.source is immutable; cache proven internal threads to avoid re-reading headers.
const knownInternalThreadIds = new Set<string>()

function rememberInternalThreadId(cache: Set<string>, threadId: string): void {
  if (cache.has(threadId)) {
    return
  }
  if (cache.size >= MAX_KNOWN_INTERNAL_THREADS) {
    const oldest = cache.values().next().value
    if (oldest !== undefined) {
      cache.delete(oldest)
    }
  }
  cache.add(threadId)
}

export type PendingCodexHealCandidate = {
  threadId: string
  rolloutPaths?: readonly string[]
}

export type FilterPendingCodexHealOptions = {
  shouldStop?: () => boolean
  onProgress?: () => void
  knownInternalThreadIds?: Set<string>
  onInternalThreadDetected?: (threadId: string) => void
  readIndexedThreads?: (
    codexHomePath: string,
    threadIds: readonly string[]
  ) => Promise<CodexStateDbIndexedThreadsResult>
  isInternalSourceRollout?: (filePath: string) => Promise<boolean>
}

export type FilterPendingCodexHealResult<T extends PendingCodexHealCandidate> =
  | { outcome: 'backfill-incomplete'; toHeal: []; skipped: [] }
  | { outcome: 'stopped'; toHeal: []; skipped: T[] }
  | { outcome: 'ready'; toHeal: T[]; skipped: T[] }

/**
 * Removes threads Codex has already indexed and `internal`-source rollouts no Codex
 * listing can show. Skips the whole pass when Codex's own backfill_state is incomplete.
 */
export async function filterPendingCodexHealThreads<T extends PendingCodexHealCandidate>(
  codexHomePath: string,
  candidates: readonly T[],
  options: FilterPendingCodexHealOptions = {}
): Promise<FilterPendingCodexHealResult<T>> {
  if (candidates.length === 0) {
    return { outcome: 'ready', toHeal: [], skipped: [] }
  }
  const shouldStop = options.shouldStop ?? ((): boolean => false)
  if (shouldStop()) {
    return { outcome: 'stopped', toHeal: [], skipped: [] }
  }

  const readIndexedThreads = options.readIndexedThreads ?? readCodexStateDbIndexedThreadsOffMain
  const dbResult = await readIndexedThreads(
    codexHomePath,
    candidates.map((candidate) => candidate.threadId)
  )
  if (shouldStop()) {
    return { outcome: 'stopped', toHeal: [], skipped: [] }
  }
  if (dbResult.kind === 'backfill-incomplete') {
    return { outcome: 'backfill-incomplete', toHeal: [], skipped: [] }
  }

  const skipped: T[] = []
  let unindexed: readonly T[]
  if (dbResult.kind === 'ok' && dbResult.indexedIds.length > 0) {
    const indexedSet = new Set(dbResult.indexedIds)
    const remaining: T[] = []
    for (const candidate of candidates) {
      if (indexedSet.has(candidate.threadId)) {
        skipped.push(candidate)
      } else {
        remaining.push(candidate)
      }
    }
    unindexed = remaining
  } else {
    // Missing or unreadable state DB falls back to healing all candidates.
    unindexed = candidates
  }

  if (unindexed.length === 0) {
    return { outcome: 'ready', toHeal: [], skipped }
  }

  const checkInternalSource: (filePath: string) => Promise<CodexRolloutInternalSourceCheck> =
    options.isInternalSourceRollout
      ? async (filePath) =>
          (await options.isInternalSourceRollout!(filePath)) ? 'internal' : 'missing'
      : checkCodexInternalSourceRollout
  const internalCache = options.knownInternalThreadIds ?? knownInternalThreadIds
  const internalFlags = Array.from({ length: unindexed.length }, () => false)
  let nextIndex = 0
  const workerCount = Math.min(INTERNAL_SOURCE_CHECK_CONCURRENCY, unindexed.length)
  const worker = async (): Promise<void> => {
    while (nextIndex < unindexed.length && !shouldStop()) {
      const index = nextIndex
      nextIndex += 1
      options.onProgress?.()
      const candidate = unindexed[index]
      const cacheKey = `${codexHomePath}\0${candidate.threadId}`
      if (!options.isInternalSourceRollout && internalCache.has(cacheKey)) {
        internalFlags[index] = true
        continue
      }
      const paths = candidate.rolloutPaths
      if (!paths || paths.length === 0) {
        continue
      }
      for (const path of paths) {
        if (shouldStop()) {
          return
        }
        const status = await checkInternalSource(path)
        if (status === 'internal') {
          internalFlags[index] = true
          if (!options.isInternalSourceRollout) {
            rememberInternalThreadId(internalCache, cacheKey)
            options.onInternalThreadDetected?.(cacheKey)
          }
          break
        }
        if (status === 'other') {
          // File exists and is non-internal; skip probing fallback paths like archived_sessions.
          break
        }
      }
    }
  }
  await Promise.all(Array.from({ length: workerCount }, () => worker()))
  if (shouldStop()) {
    return { outcome: 'stopped', toHeal: [], skipped }
  }

  const toHeal: T[] = []
  for (let i = 0; i < unindexed.length; i += 1) {
    if (internalFlags[i]) {
      skipped.push(unindexed[i])
    } else {
      toHeal.push(unindexed[i])
    }
  }
  return { outcome: 'ready', toHeal, skipped }
}

/** Candidate paths in a Codex home where a named rollout may live (active date folder or archive). */
export function resolveCodexStoreRolloutCandidatePaths(
  codexHomePath: string,
  rolloutName: string,
  rolloutStamp: string
): string[] {
  const paths: string[] = []
  const dateMatch = ROLLOUT_DATE_PREFIX.exec(rolloutStamp)
  if (dateMatch) {
    paths.push(
      join(codexHomePath, 'sessions', dateMatch[1], dateMatch[2], dateMatch[3], rolloutName)
    )
  }
  paths.push(join(codexHomePath, 'archived_sessions', rolloutName))
  return paths
}

const HEAL_PREP_YIELD_CHUNK = 4_000

/** Deduplicates candidates, excludes non-due failures, merges due failures, and yields to avoid >50ms blocks. */
export async function prepareDueHealCandidates(
  candidates: readonly PendingHealThread[],
  { failed, systemSessionsRoot }: CodexSessionIndexHealState,
  now: number,
  shouldStop: () => boolean
): Promise<(PendingHealThread & { rolloutPaths?: readonly string[] })[] | null> {
  const dueById = new Map<string, PendingHealThread & { rolloutPaths?: readonly string[] }>()
  for (let i = 0; i < candidates.length; i += 1) {
    if (i > 0 && i % HEAL_PREP_YIELD_CHUNK === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      if (shouldStop()) {
        return null
      }
    }
    const c = candidates[i]
    const threadId = c.threadId.toLowerCase()
    const previous = failed[threadId]
    if (previous !== undefined && getHealRetryTime(previous) > now) {
      continue
    }
    dueById.set(threadId, {
      ...c,
      threadId,
      rolloutPaths: c.rolloutPath ? [c.rolloutPath] : undefined
    })
  }
  for (const [threadId, entry] of Object.entries(failed)) {
    if (getHealRetryTime(entry) > now || dueById.get(threadId)?.rolloutPath) {
      continue
    }
    const locator = typeof entry === 'object' ? entry : undefined
    const rolloutStamp = locator
      ? (parseRetryRollout(locator.rolloutName, threadId)?.rolloutStamp ?? '')
      : ''
    const rolloutPaths = locator
      ? resolveCodexStoreRolloutCandidatePaths(
          dirname(systemSessionsRoot),
          locator.rolloutName,
          locator.rolloutDate ?? rolloutStamp
        ).flatMap((path) => [path, rolloutTwinPath(path)])
      : undefined
    dueById.set(threadId, { threadId, rolloutStamp, rolloutPaths })
  }
  let due = [...dueById.values()]
  let unsorted = false
  for (let i = 1; i < due.length; i += 1) {
    if (i % HEAL_PREP_YIELD_CHUNK === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      if (shouldStop()) {
        return null
      }
    }
    if (due[i - 1].rolloutStamp < due[i].rolloutStamp) {
      unsorted = true
      break
    }
  }
  if (unsorted) {
    if (due.length <= HEAL_PREP_YIELD_CHUNK) {
      due.sort((a, b) =>
        a.rolloutStamp < b.rolloutStamp ? 1 : a.rolloutStamp > b.rolloutStamp ? -1 : 0
      )
    } else {
      const sorted = await mergeSortDescendingByStamp(due, shouldStop)
      if (!sorted) {
        return null
      }
      due = sorted
    }
  }
  return due
}

async function mergeSortDescendingByStamp<T extends PendingHealThread>(
  items: T[],
  shouldStop: () => boolean
): Promise<T[] | null> {
  const n = items.length
  let src = items
  let dst = Array.from<T>({ length: n })
  for (let width = 1; width < n; width *= 2) {
    let ops = 0
    for (let left = 0; left < n; left += width * 2) {
      const mid = Math.min(left + width, n)
      const right = Math.min(left + width * 2, n)
      let i = left
      let j = mid
      let k = left
      while (i < mid && j < right) {
        dst[k++] = src[i].rolloutStamp >= src[j].rolloutStamp ? src[i++] : src[j++]
      }
      while (i < mid) {
        dst[k++] = src[i++]
      }
      while (j < right) {
        dst[k++] = src[j++]
      }
      ops += right - left
      if (ops >= HEAL_PREP_YIELD_CHUNK) {
        ops = 0
        await new Promise<void>((resolve) => setImmediate(resolve))
        if (shouldStop()) {
          return null
        }
      }
    }
    ;[src, dst] = [dst, src]
  }
  return src
}
