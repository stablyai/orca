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
  type PostCompleteCursor,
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

type BackfillArgs = AntigravityBackfillPass & AntigravityBackfillColumn

type RootBackfill = {
  historyPath: string
  items: readonly BackfillItem[]
  state: RootBackfillState
  read: ReturnType<AntigravityBackfillColumn['openRoot']>['read']
  /** The rows about to be read, so prefetching never allocates ids for a whole large root. */
  onChunk: (chunk: readonly BackfillItem[]) => void
}

/** The pass's deadline. It always admits one attempt, so an already elapsed one still advances. */
function createBackfillDeadline(overdue: (() => boolean) | undefined) {
  let attempts = 0
  let outOfTime = false
  const chunkLimit = (): number => {
    const overdueNow = overdue?.() === true
    if (attempts > 0 && overdueNow) {
      outOfTime = true
      return 0
    }
    return overdueNow ? 1 : BACKFILL_CHUNK_SIZE
  }
  return {
    /** Failed attempts count too, so slow failing roots cannot bypass the deadline. */
    noteAttempt: (): void => {
      attempts += 1
    },
    /** How many rows the next chunk may hold; 0 once time is up. */
    chunkLimit,
    isUp: (): boolean => attempts > 0 && chunkLimit() === 0,
    outOfTime: (): boolean => outOfTime
  }
}

type BackfillDeadline = ReturnType<typeof createBackfillDeadline>

function createUpdateBatch({ store, column }: BackfillArgs) {
  let updates: [string, string][] = []
  let failed = false
  const flush = async (): Promise<boolean> => {
    if (updates.length === 0) {
      return true
    }
    const values = updates
    updates = []
    const saved = await store.updateAntigravitySessions({ column, values })
    failed ||= !saved
    return saved
  }
  return {
    flush,
    /** False when a full batch could not be saved. */
    add: async (path: string, value: string): Promise<boolean> => {
      updates.push([path, value])
      return updates.length < UPDATE_BATCH_SIZE || flush()
    },
    hasFailed: (): boolean => failed
  }
}

const acceptsReads = (args: BackfillArgs): boolean => args.store.acceptingReads !== false

function readRootFailures(
  args: BackfillArgs,
  historyPath: string
): { summary: boolean; metadata: boolean } {
  const summariesDbPath = antigravitySummariesDbPath(historyPath)
  const metadata = args.sawTransientFailure(historyPath, summariesDbPath)
  return { metadata, summary: args.sawSummaryFailure?.(summariesDbPath) ?? metadata }
}

/** Reread a root's unchecked rows in cursor order, until they, the time or the store run out. */
async function sweepBackfillRoot(
  args: BackfillArgs,
  deadline: BackfillDeadline,
  { historyPath, items, state, read, onChunk }: RootBackfill
) {
  let fullCursor = state.fullCursor
  let maxCursor: PostCompleteCursor | null = state.fullMaxCursor
  const checkedRecent: string[] = []
  const batch = createUpdateBatch(args)
  let touched = false
  let incomplete = false

  const selectChunks = (): ((limit: number) => BackfillItem[]) => {
    const cursor = createBackfillChunkCursor()
    return (limit) =>
      selectNextBackfillChunk(items, state, {
        full: args.full,
        limit,
        pendingFullCursor: fullCursor,
        pendingMaxCursor: maxCursor,
        cursor
      })
  }

  function* admittedItems(): Generator<BackfillItem> {
    let nextChunk = selectChunks()
    while (!incomplete) {
      throwIfAiVaultScanCancelled(args.signal)
      const limit = acceptsReads(args) ? deadline.chunkLimit() : 0
      if (limit === 0) {
        incomplete = true
        return
      }
      let chunk = nextChunk(limit)
      if (
        chunk.length === 0 &&
        !touched &&
        args.full &&
        !state.fullComplete &&
        state.fullWrapPending
      ) {
        // Nothing remained past the old cursor after invalidation; wrap now to revisit <= cursor.
        state.fullCursor = null
        state.fullWrapPending = false
        state.recentCheckedPaths.clear()
        fullCursor = null
        nextChunk = selectChunks()
        chunk = nextChunk(limit)
      }
      if (chunk.length === 0) {
        return
      }
      touched = true
      args.cache?.noteBackfillRootAttempt(historyPath)
      onChunk(chunk)
      for (const item of chunk) {
        throwIfAiVaultScanCancelled(args.signal)
        if (!acceptsReads(args) || deadline.isUp()) {
          incomplete = true
          return
        }
        deadline.noteAttempt()
        yield item
      }
      if (chunk.length < limit) {
        return
      }
    }
  }

  /** False when the rest of the root must wait for a later pass. */
  const backfillItem = async (item: BackfillItem): Promise<boolean> => {
    const value = await read(item, state)
    if (value && !(await batch.add(item.path, value))) {
      return false
    }
    const failures = readRootFailures(args, historyPath)
    if (failures.summary) {
      // Stop early only when the summaries DB itself is unavailable; optional metadata failures
      // keep their retry debt without halting later readable rows.
      incomplete = true
      return Boolean(value)
    }
    if (state.fullComplete) {
      maxCursor = { rank: item.rank, path: item.path }
    } else if (args.full) {
      fullCursor = item.path
    }
    if (!value && !args.full && !failures.metadata) {
      checkedRecent.push(item.path)
    }
    return true
  }

  for (const item of admittedItems()) {
    try {
      if (await backfillItem(item)) {
        continue
      }
    } catch (error) {
      throwIfAiVaultScanCancelled(args.signal)
      if (error instanceof Error && error.name === 'AbortError') {
        throw error
      }
    }
    incomplete = true
    break
  }
  if (!(await batch.flush())) {
    incomplete = true
  }
  return {
    touched,
    writeFailed: batch.hasFailed(),
    progress: { incomplete, lastFullCursor: fullCursor, lastMaxCursor: maxCursor, checkedRecent }
  }
}

async function backfillRoot(
  args: BackfillArgs,
  deadline: BackfillDeadline,
  historyPath: string,
  items: readonly BackfillItem[]
): Promise<void> {
  let candidateIds: ReadonlyMap<string, ReadonlySet<string>> = new Map()
  const root = args.openRoot(historyPath, items, () => candidateIds)
  const beforeFingerprint = await root.fingerprint()
  if (beforeFingerprint === null) {
    // Rotate past roots whose fingerprint fails, so they never starve healthy ones.
    deadline.noteAttempt()
    args.cache?.noteBackfillRootAttempt(historyPath)
    return
  }
  const state = initRootBackfillState(args.cache?.getBackfill(historyPath), beforeFingerprint)
  if (isAllMissingFingerprint(beforeFingerprint)) {
    recordMissingBackfillRoot(state, items, args.full)
    args.cache?.setBackfill(historyPath, state)
    return
  }
  const { touched, writeFailed, progress } = await sweepBackfillRoot(args, deadline, {
    historyPath,
    items,
    state,
    read: root.read,
    onChunk: (chunk) => {
      candidateIds = new Map([[historyPath, new Set(chunk.map((item) => item.sessionId))]])
    }
  })
  const failures = readRootFailures(args, historyPath)
  const hasProgress = touched || (args.full && !state.fullComplete)
  if (!hasProgress || !acceptsReads(args) || writeFailed || failures.summary) {
    return
  }
  const afterFingerprint = await root.fingerprint()
  if (afterFingerprint === null) {
    return
  }
  commitBackfillPass(state, items, {
    beforeFingerprint,
    afterFingerprint,
    full: args.full,
    partialFailure: failures.metadata,
    ...progress
  })
  args.cache?.setBackfill(historyPath, state)
}

/** Reread one column of indexed Antigravity rows whose metadata changed without a transcript write. */
export async function backfillAntigravityRows(args: BackfillArgs): Promise<{ outOfTime: boolean }> {
  if (!acceptsReads(args)) {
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
  const deadline = createBackfillDeadline(args.overdue)
  const historyPaths = [...byHistoryPath.keys()]
  for (const historyPath of args.cache?.orderBackfillRoots(historyPaths) ?? historyPaths) {
    throwIfAiVaultScanCancelled(args.signal)
    if (!acceptsReads(args) || deadline.isUp()) {
      break
    }
    await backfillRoot(args, deadline, historyPath, byHistoryPath.get(historyPath)!)
    if (deadline.outOfTime()) {
      break
    }
  }
  if (args.full && !deadline.outOfTime() && acceptsReads(args)) {
    args.cache?.pruneBackfillRoots(new Set(historyPaths))
  }
  return { outOfTime: deadline.outOfTime() }
}
