import { antigravitySessionOrigin } from '../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { throwIfAiVaultScanCancelled } from '../../ai-vault/scan-lifecycle/ai-vault-scan-cancellation'
import type { AntigravityWorkspaceResolver } from '../../ai-vault/scanners/antigravity/session-scanner-antigravity-history'
import { antigravitySummariesDbPath } from '../../ai-vault/scanners/antigravity/session-scanner-antigravity-metadata'
import type { SessionFileChoice } from '../../ai-vault/session-scanner-types'
import type {
  SessionSearchFileRow,
  SessionSearchIndexStore
} from '../storage/session-search-store-types'
import {
  commitBackfillPass,
  comparePostCompleteCursor,
  createBackfillChunkCursor,
  historyFingerprintFromWorkspaceFingerprint,
  initRootBackfillState,
  recordMissingBackfillRoot,
  selectNextBackfillChunk,
  type BackfillItem
} from './session-search-antigravity-backfill-cursor'
import {
  ACP_ALL_MISSING_FINGERPRINT,
  ALL_MISSING_FINGERPRINT,
  antigravityAcpWorkspaceFingerprint,
  antigravityWorkspaceFingerprint,
  collectMissingCwdItems,
  type AntigravityWorkspaceSearchCache
} from './session-search-antigravity-workspace-cache'
import { invalidateRootsWithReadFailures } from './session-search-antigravity-prefetch'

export {
  AntigravityWorkspaceSearchCache,
  antigravityMetadataFingerprint,
  antigravityWorkspaceFingerprint
} from './session-search-antigravity-workspace-cache'

const CWD_UPDATE_BATCH_SIZE = 500
const BACKFILL_CHUNK_SIZE = 512

export type AntigravityCwdBackfillStore = Pick<
  SessionSearchIndexStore,
  'acceptingReads' | 'retentionCutoff' | 'updateSessionCwds'
>

export async function backfillAntigravitySessionCwds(args: {
  store: AntigravityCwdBackfillStore
  candidates: readonly SessionFileChoice[]
  rows: ReadonlyMap<string, SessionSearchFileRow>
  readPaths: ReadonlySet<string>
  retiredPaths: ReadonlySet<string>
  createResolver: (
    candidateIds?:
      | ReadonlyMap<string, ReadonlySet<string>>
      | (() => ReadonlyMap<string, ReadonlySet<string>>)
  ) => AntigravityWorkspaceResolver
  sawTransientFailure: (historyPath: string, dbPath: string) => boolean
  /** Optional DB-specific failure signal; when omitted, falls back to sawTransientFailure. */
  sawSummaryFailure?: (dbPath: string) => boolean
  full: boolean
  cache?: AntigravityWorkspaceSearchCache
  overdue?: () => boolean
  signal?: AbortSignal
}): Promise<{ outOfTime: boolean }> {
  const acceptsReads = () => args.store.acceptingReads !== false
  if (!acceptsReads()) {
    return { outOfTime: false }
  }
  args.cache?.syncRetentionCutoff(args.store.retentionCutoff)
  invalidateRootsWithReadFailures(args)
  const byHistoryPath = collectMissingCwdItems({
    retentionCutoff: args.store.retentionCutoff,
    candidates: args.candidates,
    rows: args.rows,
    readPaths: args.readPaths,
    retiredPaths: args.retiredPaths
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
    const isAcpRoot = items.some(
      (item) => antigravitySessionOrigin(item.path) === 'antigravity-acp'
    )
    const fingerprintRoot = (): Promise<string | null> =>
      isAcpRoot
        ? antigravityAcpWorkspaceFingerprint(historyPath, args.signal)
        : antigravityWorkspaceFingerprint(historyPath, args.signal)
    const beforeFingerprint = await fingerprintRoot()
    if (beforeFingerprint === null) {
      // Count failed fingerprint probes toward deadline admission and rotate past failing roots.
      processed += 1
      args.cache?.noteBackfillRootAttempt(historyPath)
      continue
    }

    const state = initRootBackfillState(args.cache?.getBackfill(historyPath), beforeFingerprint)
    const beforeHistoryFp = historyFingerprintFromWorkspaceFingerprint(beforeFingerprint)
    if (
      beforeFingerprint === ALL_MISSING_FINGERPRINT ||
      (isAcpRoot && beforeFingerprint === ACP_ALL_MISSING_FINGERPRINT)
    ) {
      recordMissingBackfillRoot(state, items, args.full)
      args.cache?.setBackfill(historyPath, state)
      continue
    }

    let currentChunkMap = new Map<string, ReadonlySet<string>>()
    const resolver = args.createResolver(() => currentChunkMap)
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
      const ok = await args.store.updateSessionCwds(batch)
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
          const allowOpeningPromptRead =
            !isAcpRoot &&
            !(
              state.promptCheckedHistoryFingerprint === beforeHistoryFp &&
              state.promptCheckedMaxCursor !== null &&
              state.promptCheckedMaxCursor !== undefined &&
              comparePostCompleteCursor(item, state.promptCheckedMaxCursor) <= 0
            )
          const enriched = await resolver.enrich(
            {
              agent: 'antigravity',
              sessionId: item.sessionId,
              filePath: item.path,
              cwd: null
            },
            historyPath,
            allowOpeningPromptRead ? { allowOpeningPromptRead: true } : undefined
          )
          if (enriched.cwd) {
            updates.push([item.path, enriched.cwd])
            if (updates.length >= CWD_UPDATE_BATCH_SIZE && !(await flushUpdates())) {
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
            if (!enriched.cwd) {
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
          if (!enriched.cwd) {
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
      const afterFingerprint = await fingerprintRoot()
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
