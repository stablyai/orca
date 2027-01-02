import { JournalProviderHistoryPages } from './provider-history/journal-provider-history-pages'
import { legacyProofReply } from './legacy-retirement/journal-legacy-proof-reply'
import { measureJournalConversionStorage } from './conversion/journal-conversion-storage'
import type { JournalForkPreparation } from './forks/journal-fork-preparation'
import { parentPort, workerData } from 'node:worker_threads'
import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import Database from '../../sqlite/sync-database'
import { SqliteIdleShrinkTimer } from '../../sqlite/row-cache/sqlite-idle-shrink-timer'
import { journalSqlSourceFailure } from './journal-sql-failure'
import { journalSqlStorageFailure } from './sql-writer/journal-sql-full-disk'
import type {
  JournalSqlReaderClose,
  JournalSqlReaderRequest,
  JournalSqlReaderReply
} from './journal-sql-reader-protocol'
import { prepareJournalDomainImport, type JournalDomainImport } from './journal-domain-import'
import { readJournalSqlDatabase } from './chat-reads/journal-sql-database-read'
import { readJournalSqlFindTexts, readJournalSqlPoint } from './journal-sql-point-read'
import { readJournalDomainHistoryFrame } from './history/journal-domain-history-page'
import { journalDomainImportState } from './history-import/journal-domain-import-rows'
import * as LegacySource from './database/journal-legacy-source'
import { prepareEmptyConversion } from './conversion/journal-sql-reader-empty-conversion'
import { compareJournalLegacyChat } from './database/journal-legacy-compare'
import * as WorkerLedger from '../../worker-threads/worker-send-ledger'
import { settleJournalLazyOutputs } from './output/journal-stored-output'
import { measureJournalReaderReply } from './sql-reader/journal-sql-reader-reply-limit'
import * as ReplyCredit from './sql-reader/journal-sql-reader-reply-credit'
import {
  JOURNAL_READ_SNAPSHOT_SLOW_MS,
  SlowSnapshotTimer,
  timedSqliteStatement
} from './sql-reader/journal-read-snapshot-span'
import { JournalSqlReaderWalGap } from './sql-reader/journal-sql-reader-wal-gap'

WorkerLedger.installWorkerSendLedger('orca-journal-sql-reader')

if (
  !parentPort ||
  typeof workerData?.filename !== 'string' ||
  typeof workerData.originalFilename !== 'string'
) {
  throw new Error('journal SQL reader requires a database path and parent port')
}
const port = parentPort
const databaseDirectory = dirname(workerData.filename)
const idleShrink = new SqliteIdleShrinkTimer()
const walGap = new JournalSqlReaderWalGap(workerData.filename)
let db: Database.Database | undefined
let original: Database.Database | undefined
let fork: { id: number; preparation: JournalForkPreparation } | undefined
const historyPages = new JournalProviderHistoryPages()
const conversions = new Map<number, JournalDomainImport['pages']>()
const replyCredit = ReplyCredit.parseJournalReaderReplyCreditGrant(workerData.replyCredit)
let closing = false
let closed = false
let requests = Promise.resolve()
const snapshotTimer = new SlowSnapshotTimer()
const isClosing = (): boolean =>
  closing ||
  (replyCredit !== undefined && ReplyCredit.isJournalReaderReplyCreditClosed(replyCredit))

function reply(message: JournalSqlReaderReply): void {
  if (isClosing()) {
    return
  }
  // No getter crosses to main: anything still lazy is restored before it is measured.
  settleJournalLazyOutputs(message)
  // An oversized reply fails its request instead of the receiving thread running out of memory.
  const { reply: limited, bytes } = measureJournalReaderReply(message)
  const timed = snapshotTimer.attach(limited)
  // Releases free other readers' state, so they never wait behind credit.
  if (bytes === undefined || !replyCredit || timed.type === 'released') {
    port.postMessage(timed)
    return
  }
  const creditState = takeJournalReaderReplyCredit(replyCredit, bytes)
  if (creditState === 'closed') {
    return
  }
  try {
    port.postMessage({
      ...timed,
      bytes,
      ...(creditState === 'granted' ? {} : { creditWaitExpired: true })
    })
  } catch (error) {
    // Main will never see this reply, so it can never return the credit.
    ReplyCredit.returnJournalReaderReplyCredit(replyCredit, bytes)
    throw error
  }
}

/** Blocks this reader, never main, until its reply fits, the wait expires, or close is signalled. */
function takeJournalReaderReplyCredit(
  grant: ReplyCredit.JournalReaderReplyCreditGrant,
  bytes: number
): 'granted' | 'expired' | 'closed' {
  const releases = ReplyCredit.journalReaderReplyCreditReleases(grant)
  const started = Date.now()
  let lastRelease = Atomics.load(releases.counters, releases.index)
  let lastReleaseAt = -Infinity
  while (true) {
    const released = Atomics.load(releases.counters, releases.index)
    if (ReplyCredit.isJournalReaderReplyCreditClosed(grant)) {
      return 'closed'
    }
    if (ReplyCredit.tryTakeJournalReaderReplyCredit(grant, bytes)) {
      return 'granted'
    }
    const at = Date.now()
    if (released !== lastRelease) {
      lastRelease = released
      lastReleaseAt = at
    }
    const waited = at - started
    const active = at - lastReleaseAt < ReplyCredit.JOURNAL_READER_REPLY_RECENT_RELEASE_MS
    const limit = active
      ? ReplyCredit.JOURNAL_READER_REPLY_CREDIT_WAIT_MS
      : ReplyCredit.JOURNAL_READER_REPLY_STALL_WAIT_MS
    if (waited >= limit) {
      ReplyCredit.forceJournalReaderReplyCredit(grant, bytes)
      return 'expired'
    }
    Atomics.wait(
      releases.counters,
      releases.index,
      released,
      ReplyCredit.JOURNAL_READER_REPLY_CREDIT_WAIT_SLICE_MS
    )
  }
}

try {
  db = new Database(workerData.filename, { readonly: true, fileMustExist: true, timeout: 5000 })
  db.pragma('cache_size = -2048')
  if (String(db.pragma('journal_mode', { simple: true })).toLowerCase() !== 'wal') {
    throw new Error('journal SQL reader requires WAL mode')
  }
  if (isClosing()) {
    closeReader()
  } else {
    reply({ type: 'ready' })
  }
} catch (error) {
  reply({ type: 'failed', error: journalSqlStorageFailure(error, databaseDirectory) })
  closeReader()
}
let pendingCount = 0
port.on('message', (message: JournalSqlReaderRequest | JournalSqlReaderClose) => {
  idleShrink.clear()
  if ('type' in message) {
    closing = true
    void requests.finally(closeReader)
    return
  }
  if (closing) {
    return
  }
  const { id, operation } = message
  pendingCount += 1
  requests = requests
    .then(() => handle(id, operation))
    .catch(() => {
      // Keep the serialized request chain alive across unexpected failures.
    })
    .finally(() => {
      pendingCount -= 1
      if (!closing && pendingCount === 0 && db && !fork && conversions.size === 0) {
        idleShrink.schedule(() => {
          if (closing || pendingCount !== 0 || fork || conversions.size !== 0) {
            return null
          }
          closeOriginal()
          return db ?? null
        })
      }
    })
})
port.on('close', () => {
  closing = true
  idleShrink.clear()
  closeOriginal()
})

async function handle(id: number, operation: JournalSqlReaderRequest['operation']): Promise<void> {
  if (isClosing()) {
    return
  }
  try {
    if (!db) {
      throw new Error('journal SQL reader is unavailable')
    }
    if (operation.kind === 'history-page' || operation.kind === 'history-release') {
      reply(historyPages.next(id, operation))
      return
    }
    if (fork && !operation.kind.startsWith('fork-')) {
      throw new Error('fork reader is exclusively reserved')
    }
    if (!fork && operation.kind !== 'conversion-release') {
      await walGap.wait()
      if (isClosing()) {
        return
      }
    }
    // A staged export releases each read transaction before formatting and file writes.
    if (
      operation.kind === 'point' &&
      operation.request.operation.kind === 'continuation-transcript'
    ) {
      const { stageContinuationTranscript } =
        await import('../conversation-context/agent-session-continuation-transcript')
      if (isClosing()) {
        return
      }
      let longest = 0
      const transcript = await stageContinuationTranscript(
        db,
        operation.request.sessionId,
        operation.request.operation.input,
        (source, request) => {
          if (isClosing()) {
            throw new Error('journal SQL reader is closing')
          }
          return timedSqliteStatement(
            (ms) => {
              longest = Math.max(longest, ms)
            },
            () => readJournalSqlPoint(source, request)
          )
        }
      )
      reply({
        type: 'point',
        id,
        result: { kind: 'continuation-transcript', transcript },
        ...(longest >= JOURNAL_READ_SNAPSHOT_SLOW_MS ? { snapshotMs: longest } : {})
      })
      return
    }
    snapshotTimer.start(operation)
    switch (operation.kind) {
      case 'fork-prepare': {
        if (fork || conversions.size) {
          throw new Error('fork reader reservation is not exclusive')
        }
        const { JournalForkPreparation } = await import('./forks/journal-fork-preparation')
        if (isClosing()) {
          return
        }
        fork = { id, preparation: new JournalForkPreparation(db, operation.input) }
        reply({ type: 'fork-prepared', id })
        break
      }
      case 'fork-next':
        if (fork?.id !== operation.preparationId) {
          throw new Error('fork reader preparation is no longer available')
        }
        reply({ type: 'fork-next', id, result: fork.preparation.next() })
        break
      case 'fork-release':
        if (fork?.id !== operation.preparationId) {
          throw new Error('fork reader preparation is no longer available')
        }
        fork.preparation.close()
        fork = undefined
        reply({ type: 'released', id })
        break
      case 'chat-file-check': {
        const { checkReceivedChat } = await import('./forks/chat-move-file-check')
        checkReceivedChat(operation.chat)
        reply({ type: 'chat-file-checked', id })
        break
      }
      case 'import-state':
        reply({
          type: 'import-state',
          id,
          state: journalDomainImportState(db, operation.sessionId)
        })
        break
      case 'domain-history':
        reply({
          type: 'page',
          id,
          ...readJournalDomainHistoryFrame(db, operation.request, operation.work)
        })
        break
      case 'point':
        reply(
          historyPages.start(
            id,
            operation.request.operation.kind === 'find-texts'
              ? await readJournalSqlFindTexts(
                  db,
                  operation.request.sessionId,
                  operation.request.operation
                )
              : readJournalSqlPoint(db, operation.request)
          )
        )
        break
      case 'database':
        reply({ type: 'database', id, result: readJournalSqlDatabase(db, operation.operation) })
        break
      case 'legacy-proof':
        reply(legacyProofReply(openOriginal, db, id, operation.cursor))
        break
      case 'conversion-prepare': {
        // Each frozen-source read is its own short statement; no snapshot spans the restore.
        const source = openOriginal()
        const from = LegacySource.journalLegacyConversionSource(db, operation.sessionId)
        const prepared = source
          ? (prepareJournalDomainImport(source, from) ?? prepareEmptyConversion(source, from))
          : null
        if (!prepared) {
          reply({ type: 'prepared', id, conversion: null })
          break
        }
        const { pages, ...header } = prepared
        conversions.set(id, pages)
        // A copy takes the original chat's history; the original's revision stays the original's.
        const conversion =
          from === operation.sessionId
            ? header
            : { ...header, sessionId: operation.sessionId, sourceRevision: null }
        reply({ type: 'prepared', id, conversion })
        break
      }
      case 'legacy-compare':
        reply({
          type: 'legacy-compare',
          id,
          result: compareJournalLegacyChat(openOriginal, db, operation.sessionId)
        })
        break
      case 'conversion-storage':
        reply({
          type: 'conversion-storage',
          id,
          storage: await measureJournalConversionStorage(
            workerData.originalFilename,
            openOriginal(),
            db,
            operation.sessionId,
            operation.sizedAt
          )
        })
        break
      case 'conversion-page': {
        const pages = conversions.get(operation.conversionId)
        if (!pages) {
          throw new Error('journal conversion reader is no longer available')
        }
        const next = pages.next()
        if (next.done) {
          conversions.delete(operation.conversionId)
        }
        reply({ type: 'rows', id, page: next.done ? null : next.value })
        break
      }
      case 'conversion-release':
        conversions.delete(operation.conversionId)
        reply({ type: 'released', id })
        break
    }
  } catch (error) {
    let retire = operation.kind === 'fork-prepare'
    if (fork && operation.kind !== 'history-page' && operation.kind !== 'history-release') {
      try {
        fork.preparation.close()
      } catch {
        retire = true
      }
    }
    if (retire) {
      reply({ type: 'failed', error: journalSqlStorageFailure(error, databaseDirectory) })
      closeReader()
      return
    }
    if (isClosing()) {
      return
    }
    const failed =
      operation.kind === 'conversion-prepare' || operation.kind === 'conversion-storage'
        ? journalSqlSourceFailure(error)
        : journalSqlStorageFailure(error, databaseDirectory)
    reply({ type: 'failed', id, error: failed })
  }
}

function closeReader(): void {
  if (closed) {
    return
  }
  closing = true
  closed = true
  idleShrink.clear()
  const activeFork = fork
  fork = undefined
  try {
    activeFork?.preparation.close()
  } catch {
    // Best-effort cleanup while closing the reader.
  }
  conversions.clear()
  closeOriginal()
  try {
    db?.close()
  } catch {
    // Ignore errors when closing an already-closed or failed database handle.
  }
  db = undefined
  port.close()
}

function closeOriginal(): void {
  const closing = original
  original = undefined
  try {
    closing?.close()
  } catch {}
}

function openOriginal(): Database.Database | undefined {
  return (original ??= existsSync(workerData.originalFilename)
    ? LegacySource.openJournalLegacySource(workerData.originalFilename, { timeout: 5000 })
    : undefined)
}

WorkerLedger.signalHostedUtilityWorkerLoaded()
