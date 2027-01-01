import { antigravitySummariesDbPath } from '../../ai-vault/scanners/antigravity/session-scanner-antigravity-metadata'
import { antigravityConversationIdFromTranscriptPath } from '../../ai-vault/scanners/antigravity/session-scanner-antigravity-paths'
import {
  physicalSessionCandidates,
  type SessionFileChoice
} from '../../ai-vault/session-scanner-types'
import { fileIdentity } from '../storage/session-search-file-cursor'
import type {
  SessionSearchFileRow,
  SessionSearchIndexStore
} from '../storage/session-search-store-types'
import type { AntigravityBackfillProgress } from './session-search-antigravity-workspace-cache'
import {
  isCurrentSessionSearchAlias,
  resolveSessionSearchIndexedFile,
  sessionSearchReadDecision
} from './session-search-read-decision'

const SUMMARY_PREFETCH_WINDOW = 256
const SUMMARY_PREFETCH_BUFFER_CAP = 1_024

type BufferedPrefetchEntry = {
  historyPath: string
  id: string
  candidateIndex: number
}

type AdmittedAntigravityPrefetchState = {
  scanIndex: number
  bufferedByRoot: Map<string, Set<string>>
  bufferedOrder: BufferedPrefetchEntry[]
  bufferedHead: number
  bufferedCount: number
}

export function createAdmittedAntigravityPrefetchState(): AdmittedAntigravityPrefetchState {
  return {
    scanIndex: 0,
    bufferedByRoot: new Map(),
    bufferedOrder: [],
    bufferedHead: 0,
    bufferedCount: 0
  }
}

function pruneStaleBuffered(
  state: AdmittedAntigravityPrefetchState,
  activeCandidateIndex: number
): void {
  // Retire sibling entries behind the active read (e.g. resolved via history.jsonl) so they cannot pin the buffer cap.
  while (
    state.bufferedHead < state.bufferedOrder.length &&
    state.bufferedOrder[state.bufferedHead]!.candidateIndex < activeCandidateIndex
  ) {
    const entry = state.bufferedOrder[state.bufferedHead++]!
    const set = state.bufferedByRoot.get(entry.historyPath)
    if (set?.delete(entry.id)) {
      state.bufferedCount -= 1
      if (set.size === 0) {
        state.bufferedByRoot.delete(entry.historyPath)
      }
    }
  }
  if (state.bufferedHead > 0 && state.bufferedHead >= state.bufferedOrder.length) {
    state.bufferedOrder.length = 0
    state.bufferedHead = 0
  } else if (state.bufferedHead >= SUMMARY_PREFETCH_BUFFER_CAP) {
    state.bufferedOrder = state.bufferedOrder.slice(state.bufferedHead)
    state.bufferedHead = 0
  }
}

/**
 * Advance one shared cursor across candidates while buffering sibling roots up to a bounded cap,
 * so sparse multi-root passes scan candidates at most once and interleaved roots retain 256-ID batching.
 */
export function collectAdmittedAntigravityWindow(
  candidates: readonly SessionFileChoice[],
  rows: ReadonlyMap<string, SessionSearchFileRow>,
  store: Pick<SessionSearchIndexStore, 'retentionCutoff' | 'indexedFile' | 'acceptingReads'>,
  state: AdmittedAntigravityPrefetchState,
  activeCandidateIndex: number,
  overdue?: () => boolean,
  targetHistoryPath?: string
): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>()
  if (!targetHistoryPath || overdue?.() === true) {
    return result
  }
  pruneStaleBuffered(state, activeCandidateIndex)
  const targetIds = takeBufferedWindow(state, targetHistoryPath)
  if (targetIds.size >= SUMMARY_PREFETCH_WINDOW) {
    result.set(targetHistoryPath, targetIds)
    return result
  }
  const cutoffMs = store.retentionCutoff
  let index = Math.max(state.scanIndex, activeCandidateIndex)
  for (
    ;
    index < candidates.length &&
    targetIds.size < SUMMARY_PREFETCH_WINDOW &&
    state.bufferedCount + targetIds.size < SUMMARY_PREFETCH_BUFFER_CAP;
    index++
  ) {
    if (overdue?.() === true) {
      break
    }
    const choice = candidates[index]!
    for (const candidate of physicalSessionCandidates(choice)) {
      const historyPath = candidate.antigravityHistoryPath
      if (candidate.agent !== 'antigravity' || !historyPath) {
        continue
      }
      const path = candidate.file.path
      const row = rows.get(path)
      const cursor = resolveSessionSearchIndexedFile(store, row, path, fileIdentity(candidate.file))
      const args = { candidate, row, cursor, cutoffMs }
      if (sessionSearchReadDecision(args) === 'skip') {
        // Like the index pass, stop at the kept alias so retired outranked siblings are not admitted.
        if (isCurrentSessionSearchAlias(args)) {
          break
        }
        continue
      }
      const id = antigravityConversationIdFromTranscriptPath(path)
      if (!id) {
        continue
      }
      if (historyPath === targetHistoryPath) {
        targetIds.add(id)
      } else {
        let sibling = state.bufferedByRoot.get(historyPath)
        if (!sibling) {
          sibling = new Set()
          state.bufferedByRoot.set(historyPath, sibling)
        }
        if (!sibling.has(id)) {
          sibling.add(id)
          state.bufferedOrder.push({ historyPath, id, candidateIndex: index })
          state.bufferedCount += 1
        }
      }
      // Paired aliases share one conversation id, so the first alias needing a read admits it.
      break
    }
  }
  state.scanIndex = index
  if (targetIds.size > 0) {
    result.set(targetHistoryPath, targetIds)
  }
  return result
}

function takeBufferedWindow(
  state: AdmittedAntigravityPrefetchState,
  historyPath: string
): Set<string> {
  const buffered = state.bufferedByRoot.get(historyPath)
  if (!buffered || buffered.size === 0) {
    return new Set()
  }
  if (buffered.size <= SUMMARY_PREFETCH_WINDOW) {
    state.bufferedByRoot.delete(historyPath)
    state.bufferedCount -= buffered.size
    return buffered
  }
  const taken = new Set<string>()
  for (const id of buffered) {
    taken.add(id)
    buffered.delete(id)
    state.bufferedCount -= 1
    if (taken.size >= SUMMARY_PREFETCH_WINDOW) {
      break
    }
  }
  return taken
}

export function invalidateRootsWithReadFailures(args: {
  candidates: readonly SessionFileChoice[]
  readPaths: ReadonlySet<string>
  sawTransientFailure: (historyPath: string, dbPath: string) => boolean
  sawSummaryFailure?: (dbPath: string) => boolean
  cache?: AntigravityBackfillProgress
}): void {
  if (!args.cache || args.readPaths.size === 0) {
    return
  }
  const checked = new Set<string>()
  for (const choice of args.candidates) {
    for (const candidate of physicalSessionCandidates(choice)) {
      const historyPath = candidate.antigravityHistoryPath
      if (
        candidate.agent !== 'antigravity' ||
        !historyPath ||
        !args.readPaths.has(candidate.file.path) ||
        checked.has(historyPath)
      ) {
        continue
      }
      checked.add(historyPath)
      const dbPath = antigravitySummariesDbPath(historyPath)
      if (args.sawTransientFailure(historyPath, dbPath)) {
        args.cache.markBackfillIncomplete(
          historyPath,
          args.sawSummaryFailure ? args.sawSummaryFailure(dbPath) : true
        )
      }
    }
  }
}

/** Select the smallest `limit` eligible items in ascending order without sorting the full input. */
export function selectSmallestChunk<T>(
  items: readonly T[],
  limit: number,
  include: (item: T) => boolean,
  compare: (left: T, right: T) => number
): T[] {
  if (limit <= 0) {
    return []
  }
  if (limit === 1) {
    let best: T | null = null
    for (const item of items) {
      if (include(item) && (best === null || compare(item, best) < 0)) {
        best = item
      }
    }
    return best === null ? [] : [best]
  }
  // Max-heap keeps the current largest candidate at index 0 so non-qualifying rows pay 1 comparison.
  const heap: T[] = []
  for (const item of items) {
    if (!include(item)) {
      continue
    }
    if (heap.length < limit) {
      heap.push(item)
      siftUpMax(heap, heap.length - 1, compare)
    } else if (compare(item, heap[0]!) < 0) {
      heap[0] = item
      siftDownMax(heap, 0, compare)
    }
  }
  heap.sort(compare)
  return heap
}

function siftUpMax<T>(heap: T[], startIndex: number, compare: (left: T, right: T) => number): void {
  let index = startIndex
  while (index > 0) {
    const parent = (index - 1) >> 1
    if (compare(heap[parent]!, heap[index]!) >= 0) {
      break
    }
    ;[heap[parent], heap[index]] = [heap[index]!, heap[parent]!]
    index = parent
  }
}

function siftDownMax<T>(
  heap: T[],
  startIndex: number,
  compare: (left: T, right: T) => number
): void {
  let index = startIndex
  const length = heap.length
  while (true) {
    const left = index * 2 + 1
    if (left >= length) {
      break
    }
    const right = left + 1
    const larger = right < length && compare(heap[right]!, heap[left]!) > 0 ? right : left
    if (compare(heap[index]!, heap[larger]!) >= 0) {
      break
    }
    ;[heap[index], heap[larger]] = [heap[larger]!, heap[index]!]
    index = larger
  }
}
