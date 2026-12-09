import { join } from 'node:path'
import {
  checkCodexInternalSourceRollout,
  type CodexRolloutInternalSourceCheck
} from '../rollouts/codex-rollout-session-meta'
import type { CodexStateDbIndexedThreadsResult } from './codex-state-db'
import { readCodexStateDbIndexedThreadsOffMain } from './codex-state-db-off-main'

const INTERNAL_SOURCE_CHECK_CONCURRENCY = 16
const ROLLOUT_DATE_PREFIX = /^(\d{4})-(\d{2})-(\d{2})/
const MAX_KNOWN_INTERNAL_THREADS = 50_000
// Rollout session_meta.source is immutable; cache proven internal threads to avoid re-reading headers.
const knownInternalThreadIds = new Set<string>()

function rememberInternalThreadId(threadId: string): void {
  if (knownInternalThreadIds.has(threadId)) {
    return
  }
  if (knownInternalThreadIds.size >= MAX_KNOWN_INTERNAL_THREADS) {
    const oldest = knownInternalThreadIds.values().next().value
    if (oldest !== undefined) {
      knownInternalThreadIds.delete(oldest)
    }
  }
  knownInternalThreadIds.add(threadId)
}

export type PendingCodexHealCandidate = {
  threadId: string
  rolloutPaths?: readonly string[]
}

export type FilterPendingCodexHealOptions = {
  shouldStop?: () => boolean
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
  const internalFlags = Array.from({ length: unindexed.length }, () => false)
  let nextIndex = 0
  const workerCount = Math.min(INTERNAL_SOURCE_CHECK_CONCURRENCY, unindexed.length)
  const worker = async (): Promise<void> => {
    while (nextIndex < unindexed.length && !shouldStop()) {
      const index = nextIndex
      nextIndex += 1
      const candidate = unindexed[index]
      if (!options.isInternalSourceRollout && knownInternalThreadIds.has(candidate.threadId)) {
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
            rememberInternalThreadId(candidate.threadId)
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
