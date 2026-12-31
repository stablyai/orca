// Reconciles an at-rest adopted Hermes chat journal with newer messages appended to state.db
// (e.g. by a running Hermes TUI), using a WAL-aware stat cache so unchanged reopens skip SQLite.

import { stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { BoundedMap } from '#shared/collections/bounded-map'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isLegacyAgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { activeProviderContext } from '#shared/agent-session/conversation-context/agent-session-provider-context'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { readHermesChatTranscriptWithAliasesViaWorker } from '../ai-vault/scanners/hermes/session-scanner-hermes-worker'
import { journalKeyBatches } from '../native-chat/agent-session-journal/history/journal-key-batches'
import { legacyItemBody } from '../native-chat/agent-session-journal/history-import/journal-replacement-items'
import { LEGACY_IMPORT_BLOCK_LIMITS } from '../native-chat/agent-session-journal/history-import/journal-transcript-import-limits'
import { journalLifecycleItemMutation } from '../native-chat/agent-session-journal/writing/journal-lifecycle-mutation'
import { createAtRestHistorySink } from '../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import {
  captureHistoryCatchUpView,
  runHistoryCatchUp,
  type HistoryCatchUpJournalView
} from '../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import { createHistoryCatchUpBatches } from '../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batches'
import type { StructuredAgentSessionHistoryJournal } from '../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import type { StructuredAgentSessionGoneRun } from '../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { admitTranscriptPath } from '../native-chat/transcript-discovery/transcript-path-admission'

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

function hermesLegacyIdentity(sessionId: string, recordId: string): AgentJournalItemIdentity {
  return { provider: 'legacy', agent: 'hermes', sessionId, recordId }
}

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

/** Stored messages newer than the newest one the journal holds, oldest first. Reads newest page first. */
async function readMessagesAfterOverlap(input: {
  dbPath: string
  sessionId: string
  hasRows: boolean
  reads: Pick<StructuredAgentSessionHistoryJournal['reads'], 'savedItemIds'>
  signal: AbortSignal
  check: () => void
}): Promise<NativeChatMessage[]> {
  const { dbPath, sessionId, hasRows, reads, signal, check } = input
  const newestPagesFirst: NativeChatMessage[][] = []
  let bytes = 0
  let overlapped = false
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
      return []
    }
    const { messages, aliasIdsByMessageId } = page
    bytes += page.bytes
    if (bytes > MAX_READ_BYTES && olderThan !== undefined) {
      break
    }
    const candidateKeys = messages.map(({ id }) =>
      [id, ...(aliasIdsByMessageId[id] ?? [])].map((rowId) =>
        agentJournalItemKey(hermesLegacyIdentity(sessionId, rowId))
      )
    )
    const saved = new Set<string>()
    for (const keyBatch of journalKeyBatches(candidateKeys.flat())) {
      for (const key of await reads.savedItemIds(keyBatch)) {
        saved.add(key)
      }
      check()
    }
    const lastSavedIndex = candidateKeys.findLastIndex((keys) => keys.some((key) => saved.has(key)))
    newestPagesFirst.push(messages.slice(lastSavedIndex + 1))
    overlapped = lastSavedIndex !== -1
    olderThan = page.nextCursor ?? undefined
  } while (!overlapped && olderThan !== undefined)
  // Fail closed if the journal holds rows with no proven overlap in state.db.
  return hasRows && !overlapped ? [] : newestPagesFirst.toReversed().flat()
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
    prepare: async ({ view, history, signal: catchUpSignal, check }) => {
      const baseline = await view()
      check()
      if (baseline.hasOwnWork) {
        cacheClean = true
        return null
      }
      const pendingMessages = await readMessagesAfterOverlap({
        dbPath,
        sessionId: providerSessionId,
        hasRows: baseline.hasRows,
        reads: history.reads,
        signal: catchUpSignal,
        check
      })
      if (pendingMessages.length === 0) {
        cacheClean = true
        return null
      }
      const batch = createHistoryCatchUpBatches(() => {})
      for (const message of pendingMessages) {
        await batch.pause()
        check()
        const identity = hermesLegacyIdentity(providerSessionId, message.id)
        const body = legacyItemBody(message, LEGACY_IMPORT_BLOCK_LIMITS)
        batch.push(
          journalLifecycleItemMutation(
            {
              turnScope: AGENT_JOURNAL_THREAD_SCOPE,
              observedAt: message.timestamp ?? undefined,
              // Imported user turns must never enter Orca delivery recovery.
              ...(body.kind === 'message' && body.role === 'user' ? { echoOf: null } : {})
            },
            identity,
            body
          )
        )
      }
      return batch.finish('hermes-at-rest-history', [
        baseline.epoch,
        providerSessionId,
        pendingMessages[0]!.id,
        pendingMessages.at(-1)!.id,
        pendingMessages.length
      ])
    }
  })

  if (!signal?.aborted && (outcome === 'committed' || (outcome === 'nothing' && cacheClean))) {
    cache.set(record.sessionId, {
      identityKey,
      dbPath,
      stamp: stampBeforeRead,
      cursorKey: cursorStamp(journal.cursor())
    })
  }
}
