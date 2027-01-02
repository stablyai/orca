// Reconciles an at-rest adopted Hermes chat journal with newer messages appended to state.db
// (e.g. by a running Hermes TUI), using a WAL-aware stat cache so unchanged reopens skip SQLite.

import { stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { BoundedMap } from '#shared/collections/bounded-map'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isLegacyAgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { activeProviderContext } from '#shared/agent-session/conversation-context/agent-session-provider-context'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { readHermesChatTranscriptWithAliasesViaWorker } from '../ai-vault/scanners/hermes/session-scanner-hermes-worker'
import { legacyItemBody } from '../native-chat/agent-session-journal/history-import/journal-replacement-items'
import { LEGACY_IMPORT_BLOCK_LIMITS } from '../native-chat/agent-session-journal/history-import/journal-transcript-import-limits'
import { journalLifecycleItemMutation } from '../native-chat/agent-session-journal/writing/journal-lifecycle-mutation'
import { createAtRestHistorySink } from '../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import {
  captureHistoryCatchUpView,
  runHistoryCatchUp,
  type HistoryCatchUpBatchEntry,
  type HistoryCatchUpJournalView
} from '../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import { HistoryCatchUpGroup } from '../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batch'
import { createHistoryCatchUpBatches } from '../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batches'
import type { StructuredAgentSessionHistoryJournal } from '../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import type { StructuredAgentSessionGoneRun } from '../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { admitTranscriptPath } from '../native-chat/transcript-discovery/transcript-path-admission'
import {
  candidateEntriesFor,
  hermesLegacyIdentity,
  planFoldedToolResultRevisions,
  readSavedKeys,
  type HermesOverlapPlan,
  type OverlapPage,
  type ToolRevision
} from './hermes-at-rest-folded-tool-results'

const RECONCILE_TIMEOUT_MS = 10_000
const CACHE_MAX_ENTRIES = 256
// A refresh usually overlaps in the newest page; each older page rescans the store, so those are larger.
const NEWEST_PAGE_MESSAGES = 256
const OLDER_PAGE_MESSAGES = 2_400
const MAX_READ_BYTES = 24 * 1024 * 1024
const MISSING_COOLDOWN_MS = 30_000

type CacheEntry = {
  identityKey: string
  dbPath: string
  stamp: string
  cursorKey: string
  expiresAt?: number
}

type HermesJournalView = HistoryCatchUpJournalView & {
  epoch: string
  hasRows: boolean
  hasOwnWork: boolean
}

const cache = new BoundedMap<string, CacheEntry>({ maxEntries: CACHE_MAX_ENTRIES })

function cursorStamp(cursor: { epoch: string; sequence: number }): string {
  return `${cursor.epoch}:${cursor.sequence}`
}

async function statToken(path: string): Promise<string | null> {
  try {
    const info = await stat(path, { bigint: true })
    return info.isFile() ? `${info.size}:${info.mtimeNs}:${info.ino}` : null
  } catch {
    return null
  }
}

/** SQLite WAL appends grow `state.db-wal` without touching `state.db`, so stat both files. */
async function readSqliteStoreStamp(dbPath: string): Promise<string | null> {
  const [dbToken, walToken] = await Promise.all([statToken(dbPath), statToken(`${dbPath}-wal`)])
  return dbToken ? `${dbToken}|${walToken ?? 'no-wal'}` : null
}

function resolveHermesHomePath(record: StructuredAgentSessionGoneRun['record']): string | null {
  const launched = record.launchedAccount?.accountHome
  if (launched && isLegacyAgentSessionAccountHome(launched)) {
    return launched.path
  }
  return isLegacyAgentSessionAccountHome(record.accountHome) ? record.accountHome.path : null
}

function hermesMessageMutation(
  providerSessionId: string,
  rowId: string,
  message: NativeChatMessage
) {
  const identity = hermesLegacyIdentity(providerSessionId, rowId)
  const body = legacyItemBody(message, LEGACY_IMPORT_BLOCK_LIMITS)
  return journalLifecycleItemMutation(
    {
      turnScope: AGENT_JOURNAL_THREAD_SCOPE,
      observedAt: message.timestamp ?? undefined,
      // Imported user turns must never enter Orca delivery recovery.
      ...(body.kind === 'message' && body.role === 'user' ? { echoOf: null } : {})
    },
    identity,
    body
  )
}

const isBatchLimitError = (error: unknown): boolean =>
  error instanceof Error &&
  (error.message === 'too-large' || error.message === 'history-import-full')

/** Stages saved-only revisions first, then pending-coupled revisions grouped atomically by pending index. */
async function stageRevisionsAndPending(
  batch: ReturnType<typeof createHistoryCatchUpBatches>,
  providerSessionId: string,
  revisions: readonly ToolRevision[],
  pending: readonly NativeChatMessage[],
  check: () => void
): Promise<{ stagedRevisions: ToolRevision[]; stagedPending: NativeChatMessage[] }> {
  const stagedRevisions: ToolRevision[] = []
  const buckets = new Map<number, ToolRevision[]>()
  for (const rev of revisions) {
    if (rev.requiredPendingIndex === undefined) {
      await batch.pause()
      check()
      batch.revise(hermesMessageMutation(providerSessionId, rev.rowId, rev.message), {
        canonicalItemId: rev.canonicalItemId,
        revision: rev.revision
      })
      stagedRevisions.push(rev)
    } else {
      const list = buckets.get(rev.requiredPendingIndex)
      if (list) {
        list.push(rev)
      } else {
        buckets.set(rev.requiredPendingIndex, [rev])
      }
    }
  }

  let stagedPendingEnd = 0
  let pendingLimit = pending.length
  const sortedIndexes = [...buckets.keys()].toSorted((a, b) => a - b)
  for (const requiredPendingIndex of sortedIndexes) {
    const bucketRevs = buckets.get(requiredPendingIndex)!
    const targetEnd = requiredPendingIndex + 1
    const entries: HistoryCatchUpBatchEntry[] = bucketRevs.map((rev) => ({
      mutation: hermesMessageMutation(providerSessionId, rev.rowId, rev.message),
      expected: { canonicalItemId: rev.canonicalItemId, revision: rev.revision }
    }))
    for (let index = stagedPendingEnd; index < targetEnd; index++) {
      check()
      const message = pending[index]!
      entries.push({ mutation: hermesMessageMutation(providerSessionId, message.id, message) })
    }
    let group: HistoryCatchUpGroup
    try {
      group = HistoryCatchUpGroup.prepare(entries)
    } catch (error) {
      if (isBatchLimitError(error)) {
        pendingLimit = requiredPendingIndex
        break
      }
      throw error
    }
    try {
      batch.pushGroup(group)
    } catch (error) {
      if (isBatchLimitError(error)) {
        pendingLimit = stagedPendingEnd
        break
      }
      throw error
    }
    await batch.pause()
    check()
    stagedRevisions.push(...bucketRevs)
    stagedPendingEnd = targetEnd
  }

  for (let index = stagedPendingEnd; index < pendingLimit; index++) {
    await batch.pause()
    check()
    const message = pending[index]!
    batch.push(hermesMessageMutation(providerSessionId, message.id, message))
    stagedPendingEnd = index + 1
  }
  return { stagedRevisions, stagedPending: pending.slice(0, stagedPendingEnd) }
}

/** Stored messages newer than the newest one the journal holds, oldest first. Reads newest page first. */
async function readMessagesAfterOverlap(input: {
  dbPath: string
  sessionId: string
  hasRows: boolean
  reads: Pick<StructuredAgentSessionHistoryJournal['reads'], 'savedItemIds' | 'item'>
  signal: AbortSignal
  check: () => void
}): Promise<HermesOverlapPlan> {
  const { dbPath, sessionId, hasRows, reads, signal, check } = input
  const newestPagesFirst: NativeChatMessage[][] = []
  let bytes = 0
  let overlap: OverlapPage | null = null
  let olderThan: string | undefined
  do {
    const page = await readHermesChatTranscriptWithAliasesViaWorker(
      {
        dbPath,
        sessionId,
        limit: olderThan === undefined ? NEWEST_PAGE_MESSAGES : OLDER_PAGE_MESSAGES,
        olderThan
      },
      signal
    )
    check()
    if (!page) {
      return { revisions: [], pending: [] }
    }
    const { messages, aliasIdsByMessageId } = page
    bytes += page.bytes
    if (bytes > MAX_READ_BYTES && olderThan !== undefined) {
      break
    }
    const candidateEntries = messages.map((message) =>
      candidateEntriesFor(sessionId, message, aliasIdsByMessageId)
    )
    const saved = await readSavedKeys(reads, candidateEntries, check)
    const lastSavedIndex = candidateEntries.findLastIndex((entries) =>
      entries.some((entry) => saved.has(entry.key))
    )
    newestPagesFirst.push(messages.slice(lastSavedIndex + 1))
    if (lastSavedIndex !== -1) {
      overlap = {
        messages,
        candidateEntries,
        saved,
        lastSavedIndex,
        nextCursor: page.nextCursor,
        bytes
      }
    }
    olderThan = page.nextCursor ?? undefined
  } while (!overlap && olderThan !== undefined)
  // Fail closed if the journal holds rows with no proven overlap in state.db.
  if (hasRows && !overlap) {
    return { revisions: [], pending: [] }
  }
  const pending = newestPagesFirst.toReversed().flat()
  return overlap
    ? planFoldedToolResultRevisions({
        dbPath,
        sessionId,
        overlap,
        pending,
        olderPageMessages: OLDER_PAGE_MESSAGES,
        maxReadBytes: MAX_READ_BYTES,
        reads,
        signal,
        check
      })
    : { revisions: [], pending }
}

export function forgetHermesAtRestHistory(sessionId: string): void {
  cache.delete(sessionId)
}

export async function reconcileHermesAtRestHistory(
  input: StructuredAgentSessionGoneRun
): Promise<void> {
  const { record, journal, signal, assertCurrent, logger } = input
  const { head, handleChain } = activeProviderContext(record)
  if (
    record.provider !== 'hermes' ||
    record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
    record.location.wslDistro !== null ||
    !head ||
    head.handle.agent !== 'hermes' ||
    head.handle.transport !== 'acp' ||
    !head.handle.nativeId ||
    handleChain.findLast((link) => link.origin !== 'resumed')?.origin !== 'adopted' ||
    record.forkedFrom !== undefined ||
    record.providerContextBoundary !== undefined ||
    record.providerHandoff !== undefined ||
    record.rewind !== undefined
  ) {
    return
  }

  const hermesHome = resolveHermesHomePath(record)
  if (!hermesHome) {
    return
  }
  const providerSessionId = head.handle.nativeId
  const rawDbPath = join(hermesHome, 'state.db')
  const currentCursor = cursorStamp(journal.cursor())
  const identityKey = JSON.stringify([
    record.sessionId,
    record.location.executionHostId,
    hermesHome,
    providerSessionId,
    record.currentFence,
    journal.cursor().epoch
  ])

  signal?.throwIfAborted()
  assertCurrent?.()

  const cached = cache.get(record.sessionId)
  const now = Date.now()
  if (
    cached &&
    cached.identityKey === identityKey &&
    cached.cursorKey === currentCursor &&
    cached.expiresAt !== undefined &&
    cached.expiresAt > now
  ) {
    return
  }

  const admitted = await admitTranscriptPath(dirname(rawDbPath), rawDbPath)
  signal?.throwIfAborted()
  assertCurrent?.()
  if (!admitted) {
    cache.set(record.sessionId, {
      identityKey,
      dbPath: rawDbPath,
      stamp: 'missing',
      cursorKey: currentCursor,
      expiresAt: Date.now() + MISSING_COOLDOWN_MS
    })
    return
  }

  const dbPath = admitted.path
  const stampBeforeRead = await readSqliteStoreStamp(dbPath)
  signal?.throwIfAborted()
  assertCurrent?.()
  if (!stampBeforeRead) {
    return
  }
  if (
    cached &&
    cached.identityKey === identityKey &&
    cached.dbPath === dbPath &&
    cached.stamp === stampBeforeRead &&
    cached.cursorKey === currentCursor
  ) {
    return
  }

  let cacheClean = false
  const outcome = await runHistoryCatchUp<HermesJournalView>({
    agentName: 'Hermes',
    scope: 'hermes-at-rest-history',
    sessionId: record.sessionId,
    sink: createAtRestHistorySink(input),
    signal,
    assertCurrent,
    timeoutMs: RECONCILE_TIMEOUT_MS,
    logger,
    canContinue: (initial, next) => initial.epoch === next.epoch && !next.hasOwnWork,
    readView: (history, viewSignal) =>
      captureHistoryCatchUpView(
        history,
        async () => {
          const [cursor, hasRows, endedTurns, latestPersonAt, running, pending, hasAcpTurn] =
            await Promise.all([
              history.reads.cursor(),
              history.reads.hasItems(viewSignal),
              history.reads.endedTurnCount(),
              history.reads.latestPersonAcceptedAt(),
              history.reads.runningTurn({ root: true, signal: viewSignal }),
              history.reads.pendingSubmissions(),
              history.reads.hasProviderTurn(providerSessionId)
            ])
          return {
            epoch: cursor.epoch,
            hasRows,
            hasOwnWork:
              endedTurns > 0 ||
              latestPersonAt !== null ||
              running !== null ||
              pending.length > 0 ||
              hasAcpTurn
          }
        },
        viewSignal
      ),
    prepare: async ({ view, history, signal: catchUpSignal, check, warn }) => {
      cacheClean = false
      const baseline = await view()
      check()
      if (baseline.hasOwnWork) {
        cacheClean = true
        return null
      }
      const { revisions, pending, incomplete } = await readMessagesAfterOverlap({
        dbPath,
        sessionId: providerSessionId,
        hasRows: baseline.hasRows,
        reads: history.reads,
        signal: catchUpSignal,
        check
      })
      if (incomplete) {
        warn('folded-tool-straddle-incomplete')
        cacheClean = true
        return null
      }
      if (revisions.length === 0 && pending.length === 0) {
        cacheClean = true
        return null
      }
      const batch = createHistoryCatchUpBatches(() => {})
      const { stagedRevisions, stagedPending } = await stageRevisionsAndPending(
        batch,
        providerSessionId,
        revisions,
        pending,
        check
      )
      if (batch.size === 0) {
        return null
      }
      cacheClean =
        stagedRevisions.length === revisions.length && stagedPending.length === pending.length
      const firstId = stagedRevisions[0]?.rowId ?? stagedPending[0]!.id
      const lastId = stagedPending.at(-1)?.id ?? stagedRevisions.at(-1)!.rowId
      return batch.finish('hermes-at-rest-history', [
        baseline.epoch,
        providerSessionId,
        firstId,
        lastId,
        stagedRevisions.length,
        stagedPending.length
      ])
    }
  })

  if (!signal?.aborted && cacheClean && (outcome === 'committed' || outcome === 'nothing')) {
    cache.set(record.sessionId, {
      identityKey,
      dbPath,
      stamp: stampBeforeRead,
      cursorKey: cursorStamp(journal.cursor())
    })
  }
}
