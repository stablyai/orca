import { legacyProofReply } from './journal-legacy-proof-reply'
import { measureJournalConversionStorage } from './journal-conversion-storage'
import { JournalForkPreparation } from './journal-fork-preparation'
import { parentPort, workerData } from 'node:worker_threads'
import { existsSync } from 'node:fs'
import Database from '../../sqlite/sync-database'
import { SqliteIdleShrinkTimer } from '../../sqlite/row-cache/sqlite-idle-shrink-timer'
import { journalSqlFailure, journalSqlSourceFailure } from './journal-sql-failure'
import type { JournalSqlReaderRequest, JournalSqlReaderReply } from './journal-sql-reader-protocol'
import { prepareJournalDomainImport, type JournalDomainImport } from './journal-domain-import'
import { readJournalSqlDatabase } from './journal-sql-database-read'
import { readJournalSqlPoint } from './journal-sql-point-read'
import { readJournalDomainHistoryFrame } from './journal-domain-history-page'
import { journalDomainImportState } from './journal-domain-import-rows'
import * as LegacySource from './database/journal-legacy-source'
import { compareJournalLegacyChat } from './database/journal-legacy-compare'
import { installWorkerSendLedger } from '../../worker-threads/worker-send-ledger'
import { settleJournalLazyOutputs } from './journal-stored-output'
import { measureJournalReaderReply } from './journal-sql-reader-reply-limit'
import * as ReplyCredit from './journal-sql-reader-reply-credit'
import { SlowSnapshotTimer } from './journal-read-snapshot-span'
import { JournalSqlReaderWalGap } from './journal-sql-reader-wal-gap'

installWorkerSendLedger('orca-journal-sql-reader')

if (!parentPort || typeof workerData?.filename !== 'string') {
  throw new Error('journal SQL reader requires a database path and parent port')
}
if (typeof workerData.originalFilename !== 'string') {
  throw new Error('journal SQL reader requires a database path and parent port')
}
const port = parentPort
const idleShrink = new SqliteIdleShrinkTimer()
const walGap = new JournalSqlReaderWalGap(workerData.filename)
let db: Database.Database | undefined
let original: Database.Database | undefined
let fork: { id: number; preparation: JournalForkPreparation } | undefined
const conversions = new Map<number, JournalDomainImport['pages']>()
const replyCredit = creditGrant(workerData.replyCredit)
let requests = Promise.resolve()
const snapshotTimer = new SlowSnapshotTimer()
function reply(message: JournalSqlReaderReply): void {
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
  const granted = takeJournalReaderReplyCredit(replyCredit, bytes)
  try {
    port.postMessage({ ...timed, bytes, ...(granted ? {} : { creditWaitExpired: true }) })
  } catch (error) {
    // Main will never see this reply, so it can never return the credit.
    ReplyCredit.returnJournalReaderReplyCredit(replyCredit, bytes)
    throw error
  }
}

/** Blocks this reader, never main, until its reply fits; false when it gave up waiting. */
function takeJournalReaderReplyCredit(
  grant: ReplyCredit.JournalReaderReplyCreditGrant,
  bytes: number
): boolean {
  const releases = ReplyCredit.journalReaderReplyCreditReleases(grant)
  const started = Date.now()
  let lastRelease = Atomics.load(releases.counters, releases.index)
  let lastReleaseAt = -Infinity
  while (true) {
    const released = Atomics.load(releases.counters, releases.index)
    if (ReplyCredit.tryTakeJournalReaderReplyCredit(grant, bytes)) {
      return true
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
      return false
    }
    Atomics.wait(
      releases.counters,
      releases.index,
      released,
      ReplyCredit.JOURNAL_READER_REPLY_CREDIT_WAIT_SLICE_MS
    )
  }
}

function creditGrant(value: unknown): ReplyCredit.JournalReaderReplyCreditGrant | undefined {
  const obj = value as Partial<ReplyCredit.JournalReaderReplyCreditGrant> | null
  return typeof obj?.index === 'number' && obj.credit instanceof SharedArrayBuffer
    ? { index: obj.index, credit: obj.credit }
    : undefined
}
try {
  db = new Database(workerData.filename, { readonly: true, fileMustExist: true, timeout: 5000 })
  db.pragma('cache_size = -2048')
  if (String(db.pragma('journal_mode', { simple: true })).toLowerCase() !== 'wal') {
    throw new Error('journal SQL reader requires WAL mode')
  }
  reply({ type: 'ready' })
} catch (error) {
  reply({ type: 'failed', error: journalSqlFailure(error) })
  db?.close()
  db = undefined
  port.close()
}
let pendingCount = 0
port.on('message', ({ id, operation }: JournalSqlReaderRequest) => {
  pendingCount += 1
  idleShrink.clear()
  requests = requests
    .then(() => handle(id, operation))
    .catch(() => {})
    .finally(() => {
      pendingCount -= 1
      if (pendingCount === 0 && db && !fork && conversions.size === 0) {
        idleShrink.schedule(() =>
          pendingCount === 0 && !fork && conversions.size === 0 ? (db ?? null) : null
        )
      }
    })
})
port.on('close', () => idleShrink.clear())

async function handle(id: number, operation: JournalSqlReaderRequest['operation']): Promise<void> {
  try {
    if (!db) {
      throw new Error('journal SQL reader is unavailable')
    }
    if (fork && !operation.kind.startsWith('fork-')) {
      throw new Error('fork reader is exclusively reserved')
    }
    if (!fork && operation.kind !== 'conversion-release') {
      await walGap.wait()
    }
    snapshotTimer.start(operation)
    switch (operation.kind) {
      case 'fork-prepare':
        if (fork || conversions.size) {
          throw new Error('fork reader reservation is not exclusive')
        }
        fork = { id, preparation: new JournalForkPreparation(db, operation.input) }
        reply({ type: 'fork-prepared', id })
        break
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
        reply({ type: 'point', id, result: readJournalSqlPoint(db, operation.request) })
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
      case 'legacy-compare': {
        const result = compareJournalLegacyChat(openOriginal, db, operation.sessionId)
        reply({ type: 'legacy-compare', id, result })
        break
      }
      case 'conversion-storage': {
        const storage = await measureJournalConversionStorage(
          workerData.originalFilename,
          openOriginal(),
          db,
          operation.sessionId,
          operation.sizedAt
        )
        reply({ type: 'conversion-storage', id, storage })
        break
      }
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
    if (fork) {
      try {
        fork.preparation.close()
      } catch {
        retire = true
      }
    }
    if (retire) {
      idleShrink.clear()
      reply({ type: 'failed', error: journalSqlFailure(error) })
      try {
        db?.close()
      } catch {}
      db = undefined
      port.close()
      return
    }
    const failed =
      operation.kind === 'conversion-prepare' || operation.kind === 'conversion-storage'
        ? journalSqlSourceFailure(error)
        : journalSqlFailure(error)
    reply({ type: 'failed', id, error: failed })
  }
}

function openOriginal(): Database.Database | undefined {
  return (original ??= existsSync(workerData.originalFilename)
    ? LegacySource.openJournalLegacySource(workerData.originalFilename, { timeout: 5000 })
    : undefined)
}

/** Preserve empty saved epochs independently of legacy-source retirement. */
function prepareEmptyConversion(
  source: Database.Database,
  sessionId: string
): JournalDomainImport | null {
  const session = source
    .prepare('SELECT workspace_id,epoch FROM journal_sessions WHERE session_id=?')
    .get(sessionId)
  if (!session) {
    return null
  }
  const hasRows = ['journal_rows', 'queued_messages', 'journal_outcome_epochs'].some((table) =>
    source.prepare(`SELECT 1 FROM ${table} WHERE session_id=? LIMIT 1`).get(sessionId)
  )
  if (hasRows) {
    return null
  }
  return {
    sessionId,
    workspaceId: String(session.workspace_id),
    epoch: String(session.epoch),
    sourceRevision: LegacySource.journalLegacyChatRevision(source, sessionId),
    head: {
      lastSequence: 0,
      highestFence: 0,
      contextBoundary: 0,
      lastActivityAt: 0,
      derivedTurnItemId: null,
      historyOrigin: null,
      queueFailureBoundary: 0,
      queuePauseMarks: { latestStop: null, resumedSequence: 0, reopenedSequence: 0 }
    },
    pages: (function* () {})()
  }
}
