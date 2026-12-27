import { throwIfAiVaultScanCancelled } from '../../ai-vault/scan-lifecycle/ai-vault-scan-cancellation'
import { antigravitySummariesDbPath } from '../../ai-vault/scanners/antigravity/session-scanner-antigravity-metadata'
import type { SessionFileChoice } from '../../ai-vault/session-scanner-types'
import type {
  AntigravityColumnUpdate,
  SessionSearchFileRow,
  SessionSearchIndexStore
} from '../storage/session-search-store-types'
import {
  commitBackfillPass,
  createBackfillChunkCursor,
  initRootBackfillState,
  recordMissingBackfillRoot,
  selectNextBackfillChunk,
  type BackfillItem,
  type RootBackfillState
} from './session-search-antigravity-backfill-cursor'
import {
  collectBackfillItems,
  isAllMissingFingerprint,
  type AntigravityBackfillProgress
} from './session-search-antigravity-workspace-cache'
import { invalidateRootsWithReadFailures } from './session-search-antigravity-prefetch'

const UPDATE_BATCH_SIZE = 500
const BACKFILL_CHUNK_SIZE = 512

export type AntigravityBackfillStore = Pick<
  SessionSearchIndexStore,
  'acceptingReads' | 'retentionCutoff' | 'updateAntigravitySessions'
>

export type AntigravityBackfillCandidateIds = () => ReadonlyMap<string, ReadonlySet<string>>

export type AntigravityBackfillPass = {
  store: AntigravityBackfillStore
  candidates: readonly SessionFileChoice[]
  rows: ReadonlyMap<string, SessionSearchFileRow>
  readPaths: ReadonlySet<string>
  retiredPaths: ReadonlySet<string>
  sawTransientFailure: (historyPath: string, dbPath: string) => boolean
  /** Optional DB-specific failure signal; when omitted, falls back to sawTransientFailure. */
  sawSummaryFailure?: (dbPath: string) => boolean
  full: boolean
  cache?: AntigravityBackfillProgress
  overdue?: () => boolean
  signal?: AbortSignal
}

/** What one backfill rereads: which rows it owns, what invalidates a root, and the column it writes. */
export type AntigravityBackfillColumn = {
  column: AntigravityColumnUpdate['column']
  includeRow: (row: SessionSearchFileRow) => boolean
  openRoot: (
    historyPath: string,
    items: readonly BackfillItem[],
    candidateIds: AntigravityBackfillCandidateIds
  ) => {
    fingerprint: () => Promise<string | null>
    /** The value to write, or null when the row needs no update. */
    read: (item: BackfillItem, state: RootBackfillState) => Promise<string | null>
  }
}

/** Reread one column of indexed Antigravity rows whose metadata changed without a transcript write. */
export async function backfillAntigravityRows(
  args: AntigravityBackfillPass & AntigravityBackfillColumn
): Promise<{ outOfTime: boolean }> {
  const acceptsReads = () => args.store.acceptingReads !== false
  if (!acceptsReads()) {
    return { outOfTime: false }
  }
  args.cache?.syncRetentionCutoff(args.store.retentionCutoff)
  invalidateRootsWithReadFailures(args)
  const byHistoryPath = collectBackfillItems({
    retentionCutoff: args.store.retentionCutoff,
    candidates: args.candidates,
    rows: args.rows,
    readPaths: args.readPaths,
    retiredPaths: args.retiredPaths,
    includeRow: args.includeRow
  })
  if (byHistoryPath.size === 0) {
    return { outOfTime: false }
  }

  let outOfTime = false
  let processed = 0
  const orderedRoots = args.cache
    ? args.cache.orderBackfillRoots([...byHistoryPath.keys()])
    : [...byHistoryPath.keys()]

  for (const historyPath of orderedRoots) {
    const items = byHistoryPath.get(historyPath)!
    throwIfAiVaultScanCancelled(args.signal)
    if (!acceptsReads()) {
      break
    }
    if (processed > 0 && args.overdue?.() === true) {
      outOfTime = true
      break
    }
    let currentChunkMap = new Map<string, ReadonlySet<string>>()
    const root = args.openRoot(historyPath, items, () => currentChunkMap)
    const beforeFingerprint = await root.fingerprint()
    if (beforeFingerprint === null) {
      // Count failed fingerprint probes toward deadline admission and rotate past failing roots.
      processed += 1
      args.cache?.noteBackfillRootAttempt(historyPath)
      continue
    }

    const state = initRootBackfillState(args.cache?.getBackfill(historyPath), beforeFingerprint)
    if (isAllMissingFingerprint(beforeFingerprint)) {
      recordMissingBackfillRoot(state, items, args.full)
      args.cache?.setBackfill(historyPath, state)
      continue
    }

    const summariesDbPath = antigravitySummariesDbPath(historyPath)
    let committedFullCursor = state.fullCursor
    let committedMaxCursor = state.fullMaxCursor
    let pendingFullCursor = committedFullCursor
    let pendingMaxCursor = committedMaxCursor
    let chunkCursor = createBackfillChunkCursor()
    const checkedRecent: string[] = []
    let updates: [string, string][] = []
    let incomplete = false
    let writeFailed = false
    let rootTouched = false

    const flushUpdates = async (): Promise<boolean> => {
      if (updates.length === 0) {
        committedFullCursor = pendingFullCursor
        committedMaxCursor = pendingMaxCursor
        return true
      }
      const batch = updates
      updates = []
      const ok = await args.store.updateAntigravitySessions({
        column: args.column,
        values: batch
      })
      if (!ok) {
        writeFailed = true
        return false
      }
      committedFullCursor = pendingFullCursor
      committedMaxCursor = pendingMaxCursor
      return true
    }

    const nextChunk = (limit: number): BackfillItem[] =>
      selectNextBackfillChunk(items, state, {
        full: args.full,
        limit,
        pendingFullCursor,
        pendingMaxCursor,
        cursor: chunkCursor
      })

    while (true) {
      throwIfAiVaultScanCancelled(args.signal)
      if (!acceptsReads()) {
        incomplete = true
        break
      }
      const overdueNow = args.overdue?.() === true
      if (processed > 0 && overdueNow) {
        outOfTime = true
        incomplete = true
        break
      }
      const limit = overdueNow ? 1 : BACKFILL_CHUNK_SIZE
      let chunk = nextChunk(limit)
      if (
        chunk.length === 0 &&
        !rootTouched &&
        args.full &&
        !state.fullComplete &&
        state.fullWrapPending
      ) {
        // Nothing remained past the old cursor after invalidation; wrap now to revisit <= cursor.
        state.fullCursor = null
        state.fullWrapPending = false
        state.recentCheckedPaths.clear()
        committedFullCursor = null
        pendingFullCursor = null
        chunkCursor = createBackfillChunkCursor()
        chunk = nextChunk(limit)
      }
      if (chunk.length === 0) {
        break
      }
      rootTouched = true
      args.cache?.noteBackfillRootAttempt(historyPath)
      // Bound prefetch IDs to the admitted chunk so large backfills never allocate O(N) Sets upfront.
      currentChunkMap = new Map([[historyPath, new Set(chunk.map((item) => item.sessionId))]])
      for (const item of chunk) {
        throwIfAiVaultScanCancelled(args.signal)
        if (!acceptsReads()) {
          incomplete = true
          break
        }
        // Always admit at least one item per pass so an already-elapsed deadline still advances.
        if (processed > 0 && args.overdue?.() === true) {
          outOfTime = true
          incomplete = true
          break
        }
        // Count every admitted attempt (including failures) so slow failing roots cannot bypass the deadline.
        processed += 1
        try {
          const value = await root.read(item, state)
          if (value) {
            updates.push([item.path, value])
            if (updates.length >= UPDATE_BATCH_SIZE && !(await flushUpdates())) {
              incomplete = true
              break
            }
          }
          // Stop early only when the summaries DB itself is transiently unavailable; optional
          // metadata read failures (e.g. unreadable projects.json) retain retry debt without
          // halting later readable summary resolutions.
          const summaryFailed = args.sawSummaryFailure
            ? args.sawSummaryFailure(summariesDbPath)
            : args.sawTransientFailure(historyPath, summariesDbPath)
          if (summaryFailed) {
            incomplete = true
            if (!value) {
              break
            }
            continue
          }
          const metadataFailed = args.sawTransientFailure(historyPath, summariesDbPath)
          if (state.fullComplete) {
            pendingMaxCursor = { rank: item.rank, path: item.path }
          } else if (args.full) {
            pendingFullCursor = item.path
          }
          if (!value) {
            if (!args.full && !metadataFailed) {
              checkedRecent.push(item.path)
            }
            if (updates.length === 0) {
              committedFullCursor = pendingFullCursor
              committedMaxCursor = pendingMaxCursor
            }
          }
        } catch (error) {
          throwIfAiVaultScanCancelled(args.signal)
          if (error instanceof Error && error.name === 'AbortError') {
            throw error
          }
          incomplete = true
          break
        }
      }
      if (incomplete || chunk.length < limit) {
        break
      }
    }

    if (!(await flushUpdates())) {
      incomplete = true
    }
    const rootPartialFailure = args.sawTransientFailure(historyPath, summariesDbPath)
    const rootSummaryFailed = args.sawSummaryFailure
      ? args.sawSummaryFailure(summariesDbPath)
      : rootPartialFailure
    if (
      (rootTouched || (args.full && !state.fullComplete)) &&
      acceptsReads() &&
      !writeFailed &&
      !rootSummaryFailed
    ) {
      const afterFingerprint = await root.fingerprint()
      if (afterFingerprint !== null) {
        commitBackfillPass(state, items, {
          beforeFingerprint,
          afterFingerprint,
          full: args.full,
          incomplete,
          partialFailure: rootPartialFailure,
          lastFullCursor: committedFullCursor,
          lastMaxCursor: committedMaxCursor,
          checkedRecent
        })
        args.cache?.setBackfill(historyPath, state)
      }
    }
    if (outOfTime) {
      break
    }
  }

  if (args.full && !outOfTime && acceptsReads()) {
    args.cache?.pruneBackfillRoots(new Set(byHistoryPath.keys()))
  }

  return { outOfTime }
}
