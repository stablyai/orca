import { selectSmallestChunk } from './session-search-antigravity-prefetch'
export { selectSmallestChunk }

export const MAX_RECENT_CHECKED_PATHS = 2_048
export const MAX_PARTIAL_FAILURE_SWEEPS = 1

export type PostCompleteCursor = {
  /** Monotonic sessions.id in SQLite (falls back to mtimeMs in synthetic tests) so restored older transcripts are never skipped. */
  rank: number
  path: string
}

export type BackfillItem = {
  path: string
  sessionId: string
  rank: number
}

export type RootBackfillState = {
  fingerprint: string
  /** True once a full sweep has checked every missing-cwd row at this fingerprint. */
  fullComplete: boolean
  /** Highest (mtimeMs, path) observed after fullComplete, resuming late batches in O(1) memory. */
  fullMaxCursor: PostCompleteCursor | null
  /** Lexicographical path cursor resuming an interrupted full sweep in O(1) memory. */
  fullCursor: string | null
  /** True when metadata changed after fullCursor started, so EOF wraps once to revisit <= cursor. */
  fullWrapPending: boolean
  /** Completed full sweeps under persistent optional-metadata failure at this fingerprint. */
  partialFailureSweeps: number
  /** True when an earlier deadline-limited pass in this sweep saw an optional metadata failure. */
  partialFailurePending?: boolean
  /** history.jsonl fingerprint last fully checked for legacy prompt-only matches. */
  promptCheckedHistoryFingerprint?: string | null
  /** Highest cursor checked at promptCheckedHistoryFingerprint so WAL-only churn skips prefix reads. */
  promptCheckedMaxCursor?: PostCompleteCursor | null
  /** Unresolved paths checked during recent-only passes before a full sweep completes. */
  recentCheckedPaths: Set<string>
}

export function historyFingerprintFromWorkspaceFingerprint(fingerprint: string): string {
  const sep = fingerprint.indexOf('|')
  return sep === -1 ? fingerprint : fingerprint.slice(0, sep)
}

export function compareBackfillPath(left: { path: string }, right: { path: string }): number {
  return left.path < right.path ? -1 : left.path > right.path ? 1 : 0
}

export function comparePostCompleteCursor(
  left: PostCompleteCursor,
  right: PostCompleteCursor
): number {
  return left.rank - right.rank || compareBackfillPath(left, right)
}

/** Preserve in-flight full-sweep cursor across metadata churn so late rows never starve. */
export function initRootBackfillState(
  existing: RootBackfillState | undefined,
  beforeFingerprint: string
): RootBackfillState {
  if (existing && existing.fingerprint === beforeFingerprint) {
    return existing
  }
  const keepCursor = existing && !existing.fullComplete ? existing.fullCursor : null
  const beforeHistoryFp = historyFingerprintFromWorkspaceFingerprint(beforeFingerprint)
  const keepPromptChecked = existing?.promptCheckedHistoryFingerprint === beforeHistoryFp
  return {
    fingerprint: beforeFingerprint,
    fullComplete: false,
    fullMaxCursor: null,
    fullCursor: keepCursor,
    fullWrapPending: keepCursor !== null,
    partialFailureSweeps: 0,
    partialFailurePending: false,
    promptCheckedHistoryFingerprint: keepPromptChecked ? beforeHistoryFp : null,
    promptCheckedMaxCursor: keepPromptChecked ? (existing.promptCheckedMaxCursor ?? null) : null,
    recentCheckedPaths: new Set()
  }
}

function markFullComplete(
  state: RootBackfillState,
  items: readonly PostCompleteCursor[],
  historyFingerprint?: string
): void {
  state.fullComplete = true
  state.fullCursor = null
  state.fullWrapPending = false
  state.fullMaxCursor = maxCursor(items, state.fullMaxCursor)
  if (historyFingerprint !== undefined) {
    state.promptCheckedHistoryFingerprint = historyFingerprint
    state.promptCheckedMaxCursor = maxCursor(items, state.promptCheckedMaxCursor ?? null)
  }
  state.recentCheckedPaths.clear()
}

export function recordMissingBackfillRoot(
  state: RootBackfillState,
  items: readonly PostCompleteCursor[],
  full: boolean
): void {
  if (full) {
    markFullComplete(state, items)
    return
  }
  recordRecentCheckedPaths(
    state,
    items.map((item) => item.path)
  )
}

function recordRecentCheckedPaths(state: RootBackfillState, paths: readonly string[]): void {
  for (const path of paths) {
    if (state.recentCheckedPaths.size >= MAX_RECENT_CHECKED_PATHS) {
      break
    }
    state.recentCheckedPaths.add(path)
  }
}

export function commitBackfillPass(
  state: RootBackfillState,
  items: readonly PostCompleteCursor[],
  progress: {
    beforeFingerprint: string
    afterFingerprint: string
    full: boolean
    incomplete: boolean
    partialFailure?: boolean
    lastFullCursor: string | null
    lastMaxCursor: PostCompleteCursor | null
    checkedRecent: readonly string[]
  }
): void {
  if (progress.afterFingerprint !== progress.beforeFingerprint) {
    state.fingerprint = progress.afterFingerprint
    state.partialFailureSweeps = 0
    state.partialFailurePending = false
    state.recentCheckedPaths.clear()
    if (
      historyFingerprintFromWorkspaceFingerprint(progress.afterFingerprint) !==
      state.promptCheckedHistoryFingerprint
    ) {
      state.promptCheckedHistoryFingerprint = null
      state.promptCheckedMaxCursor = null
    }
    if (state.fullComplete) {
      state.fullComplete = false
      state.fullMaxCursor = null
      state.fullCursor = null
      state.fullWrapPending = false
      return
    }
    if (progress.full) {
      state.fullCursor = progress.incomplete ? progress.lastFullCursor : null
    }
    state.fullWrapPending = state.fullCursor !== null
    return
  }
  const historyFp = historyFingerprintFromWorkspaceFingerprint(progress.afterFingerprint)
  const effectivePartialFailure = Boolean(
    progress.partialFailure ||
    (progress.full && !progress.incomplete && state.partialFailurePending)
  )
  if (effectivePartialFailure) {
    if (progress.full && !progress.incomplete) {
      state.partialFailurePending = false
      // Allow one retry sweep for transient errors; settle afterward until metadata changes.
      state.partialFailureSweeps += 1
      if (state.partialFailureSweeps > MAX_PARTIAL_FAILURE_SWEEPS) {
        markFullComplete(state, items, historyFp)
        return
      }
      state.fullCursor = null
      state.fullWrapPending = false
      return
    }
    if (progress.full) {
      state.fullCursor = progress.lastFullCursor
      state.partialFailurePending = true
    }
    return
  }
  if (state.fullComplete) {
    // Only advance fullMaxCursor with complete discovery; recent-only passes record checked paths
    // so an older-mtime row with a lower sessionRowId is never jumped over before the next full sweep.
    if (progress.full) {
      if (!progress.incomplete) {
        state.fullMaxCursor = maxCursor(items, state.fullMaxCursor)
        state.promptCheckedHistoryFingerprint = historyFp
        state.promptCheckedMaxCursor = maxCursor(items, state.promptCheckedMaxCursor ?? null)
        state.recentCheckedPaths.clear()
      } else if (progress.lastMaxCursor) {
        state.fullMaxCursor = maxCursor([progress.lastMaxCursor], state.fullMaxCursor)
      }
      return
    }
    recordRecentCheckedPaths(state, progress.checkedRecent)
    return
  }
  if (!progress.full) {
    recordRecentCheckedPaths(state, progress.checkedRecent)
    return
  }
  if (progress.incomplete) {
    state.fullCursor = progress.lastFullCursor
    return
  }
  if (state.fullWrapPending) {
    state.fullCursor = null
    state.fullWrapPending = false
    state.recentCheckedPaths.clear()
    return
  }
  markFullComplete(state, items, historyFp)
}

export type BackfillChunkCursor = {
  /** Materialized sorted remainder created only if a pass continues past chunk 1. */
  sortedRemainder: BackfillItem[] | null
  sortedOffset: number
  recentScanIndex: number
  chunksServed: number
}

export function createBackfillChunkCursor(): BackfillChunkCursor {
  return { sortedRemainder: null, sortedOffset: 0, recentScanIndex: 0, chunksServed: 0 }
}

export function selectNextBackfillChunk(
  items: readonly BackfillItem[],
  state: RootBackfillState,
  args: {
    full: boolean
    limit: number
    pendingFullCursor: string | null
    pendingMaxCursor: PostCompleteCursor | null
    cursor: BackfillChunkCursor
  }
): BackfillItem[] {
  const { cursor } = args
  if (state.fullComplete || args.full) {
    if (cursor.sortedRemainder !== null) {
      const slice = cursor.sortedRemainder.slice(
        cursor.sortedOffset,
        cursor.sortedOffset + args.limit
      )
      cursor.sortedOffset += slice.length
      cursor.chunksServed += 1
      return slice
    }
    const include = state.fullComplete
      ? (item: BackfillItem) =>
          (!args.pendingMaxCursor || comparePostCompleteCursor(item, args.pendingMaxCursor) > 0) &&
          !state.recentCheckedPaths.has(item.path)
      : (item: BackfillItem) =>
          (args.pendingFullCursor === null || item.path > args.pendingFullCursor) &&
          !state.recentCheckedPaths.has(item.path)
    const compare = state.fullComplete ? comparePostCompleteCursor : compareBackfillPath
    // Chunk 1 uses O(N) top-K selection so deadline-capped passes avoid sorting all N rows;
    // if a fast pass continues to chunk 2, sort the remaining eligible rows once to stay O(N log N).
    if (cursor.chunksServed === 0) {
      const chunk = selectSmallestChunk(items, args.limit, include, compare)
      cursor.chunksServed += 1
      return chunk
    }
    const remainder = items.filter(include).sort(compare)
    cursor.sortedRemainder = remainder
    cursor.sortedOffset = Math.min(args.limit, remainder.length)
    cursor.chunksServed += 1
    return remainder.slice(0, cursor.sortedOffset)
  }
  const chunk: BackfillItem[] = []
  while (cursor.recentScanIndex < items.length && chunk.length < args.limit) {
    const item = items[cursor.recentScanIndex++]!
    if (
      (state.fullCursor === null || item.path > state.fullCursor) &&
      !state.recentCheckedPaths.has(item.path)
    ) {
      chunk.push(item)
    }
  }
  cursor.chunksServed += 1
  return chunk
}

function maxCursor(
  items: readonly PostCompleteCursor[],
  initial: PostCompleteCursor | null
): PostCompleteCursor | null {
  let max = initial
  for (const item of items) {
    if (!max || comparePostCompleteCursor(item, max) > 0) {
      max = { rank: item.rank, path: item.path }
    }
  }
  return max
}
