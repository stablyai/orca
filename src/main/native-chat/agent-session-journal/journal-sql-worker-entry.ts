import { JournalForkStages } from './forks/journal-fork-stages'
import { createJournalDeferredIndexController } from './database/journal-deferred-indexes'
import { parentPort, workerData } from 'node:worker_threads'
import type Database from '../../sqlite/sync-database'
import type { JournalLegacyCustody } from './database/journal-legacy-custody'
import { JournalCheckpointOwner } from './database/journal-checkpoint-owner'
import { journalWalWriterRelief } from './database/journal-wal-writer-relief'
import { JournalSqlBatch } from './sql-writer/journal-sql-batch'
import { JournalSqlCommand } from './writing/journal-sql-command'
import type {
  JournalSqlWriteContext,
  JournalSqlWriteRequest
} from './sql-writer/journal-sql-write-request'
import {
  journalDestinationMatches,
  openJournalSqlWorkerDatabase,
  runJournalSqlWorkerWrites
} from './sql-writer/journal-sql-worker-writes'
import { journalSqlFailure } from './journal-sql-failure'
import { journalSqlStorageFailure } from './sql-writer/journal-sql-full-disk'
import type { JournalSqlRequest, JournalSqlResponse } from './sql-writer/journal-sql-protocol'
import { tryFoldJournalTextTails } from './text-tail/journal-text-tail'
import { installWorkerSendLedger } from '../../worker-threads/worker-send-ledger'
import { JournalSqlQueueClock } from './sql-writer/journal-sql-writer-timing'
import { JournalSqlWriterQueue } from './sql-writer/journal-sql-writer-queue'
import { SqliteIdleShrinkTimer } from '../../sqlite/row-cache/sqlite-idle-shrink-timer'
import {
  setJournalStoredOutputWrites,
  settleJournalLazyOutputs
} from './output/journal-stored-output'
import { setJournalTextTailWrites } from './text-tail/journal-text-tail-writes'

installWorkerSendLedger('orca-journal-sql-writer')

if (
  !parentPort ||
  !workerData ||
  typeof workerData.filename !== 'string' ||
  typeof workerData.stateDirectory !== 'string'
) {
  throw new Error('journal SQL owner requires a path and parent port')
}
const port = parentPort
const stateDirectory: string = workerData.stateDirectory
setJournalStoredOutputWrites(workerData.storedOutputWrites !== false)
setJournalTextTailWrites(workerData.textTailWrites !== false)
const CONTROL_COMMANDS = new Set([
  'close',
  'promote',
  'stored-output-writes',
  'text-tail-writes',
  'start-deferred-indexes'
])
let db: Database.Database | undefined
let batch: JournalSqlBatch | undefined
let commands: JournalSqlCommand | undefined
let forks: JournalForkStages | undefined
let checkpoint: JournalCheckpointOwner | undefined
let checkpointClosing: Promise<void> | undefined
let destinationMain: string | undefined
let legacyCustody: JournalLegacyCustody | undefined
let readOnly = true
let fault: unknown
let closing = false
let scheduled = false
const deferredIndexes = createJournalDeferredIndexController()
const idleShrink = new SqliteIdleShrinkTimer()
const queue = new JournalSqlWriterQueue()
const clock = new JournalSqlQueueClock()

async function open(): Promise<void> {
  try {
    const opened = await openJournalSqlWorkerDatabase(
      workerData.filename,
      stateDirectory,
      workerData.measureWriteVolume,
      workerData.initialized === true
    )
    db = opened.db
    destinationMain = opened.destinationMain
    readOnly = opened.readOnly
    legacyCustody = opened.legacyCustody
    forks = new JournalForkStages(db, stateDirectory)
    commands = new JournalSqlCommand(db, stateDirectory, forks)
    if (!readOnly) {
      checkpoint = new JournalCheckpointOwner(db, workerData.filename, {
        relief: journalWalWriterRelief(db, workerData.filename)
      })
    }
    batch = new JournalSqlBatch(db, checkpoint, workerData.shuttingDown)
    reply({ type: 'ready', readOnly })
    scheduleIdleShrink()
  } catch (error) {
    fault = error
    reply({
      type: 'failed',
      outcome: 'not-dispatched',
      fatal: true,
      error: journalSqlStorageFailure(error, stateDirectory)
    })
    discardLegacyCustody()
    db?.close()
    port.close()
  }
}
void open()

function discardLegacyCustody(): void {
  legacyCustody?.endPass()
  legacyCustody = undefined
}

port.on('message', (request: JournalSqlRequest) => {
  if (request.command.type === 'promote') {
    queue.promote(request.command.sessionId)
    return
  }
  if (request.command.type === 'stored-output-writes') {
    setJournalStoredOutputWrites(request.command.enabled)
    return
  }
  if (request.command.type === 'text-tail-writes') {
    setJournalTextTailWrites(request.command.enabled)
    if (!request.command.enabled && !closing && !readOnly && db) {
      tryFoldJournalTextTails(db)
    }
    return
  }
  if (request.command.type === 'start-deferred-indexes') {
    if (!closing) {
      deferredIndexes.start(
        db,
        readOnly,
        () => closing || scheduled || queue.size > 0 || checkpoint?.oversized() === true,
        () => {
          checkpoint?.afterCommit()
          scheduleIdleShrink()
        }
      )
    }
    return
  }
  if (closing || !db) {
    reply({
      type: 'failed',
      id: request.id,
      outcome: 'not-dispatched',
      error: journalSqlFailure(new Error('journal SQL owner is closing'))
    })
    return
  }
  if (request.command.type === 'close') {
    idleShrink.clear()
    deferredIndexes.stop()
    closing = true
    discardLegacyCustody()
    checkpointClosing = checkpoint?.close()
    void checkpointClosing?.catch(() => undefined)
  } else {
    scheduleIdleShrink()
  }
  clock.receive(request.id)
  queue.push(request)
  if (!scheduled) {
    scheduled = true
    setImmediate(() => {
      void drain()
    })
  }
})

function reply(response: JournalSqlResponse): void {
  settleJournalLazyOutputs(response)
  port.postMessage(response)
}

/** Bound ready work before opening a transaction, then yield after its acknowledgements. */
async function drain(): Promise<void> {
  const depth = queue.size
  const startedAt = performance.now()
  const pending = queue.take()
  const urgent = pending.every((request) => request.urgent)
  const writes = pending.filter(
    (request): request is JournalSqlWriteRequest => !CONTROL_COMMANDS.has(request.command.type)
  )
  const close = pending.find((request) => request.command.type === 'close')
  const database = db
  let retried = false
  if (writes.length > 0 && database && batch && commands) {
    const context: JournalSqlWriteContext = {
      database,
      executor: commands,
      forks: forks!,
      stateDirectory,
      legacyCustody,
      destinationCurrent: (operation) =>
        journalDestinationMatches(workerData.filename, destinationMain, operation.destination)
    }
    const writeResult = await runJournalSqlWorkerWrites(context, batch, writes, {
      urgent,
      readOnly,
      fault
    })
    fault = writeResult.fault
    if (batch.fault) {
      fault ??= batch.fault
      discardLegacyCustody()
    }
    let { responses } = writeResult
    const { rolledBack } = writeResult
    // A whole-transaction failure (a full disk) sends each write back alone, so only its cause fails.
    const runMs = performance.now() - startedAt
    if (rolledBack && writes.length > 1) {
      for (const request of writes) {
        clock.retried(request.id, runMs)
      }
      queue.retryAlone(writes)
      retried = true
      responses = []
    }
    const walFrames = checkpoint?.log ?? 0
    // A transfer failure after COMMIT must surface as a lost acknowledgement, never a rollback.
    for (const [index, response] of responses.entries()) {
      const request = writes[index]!
      reply({
        ...response,
        timing: {
          depth,
          ...clock.timing(request, startedAt, runMs),
          batch: writes.length,
          walFrames
        }
      })
    }
  }
  for (const request of retried ? [] : pending) {
    clock.forget(request.id)
  }
  if (close) {
    try {
      if (!readOnly && db) {
        tryFoldJournalTextTails(db)
      }
      await (checkpointClosing ?? checkpoint?.close())
      db?.close()
      db = undefined
      reply({ type: 'done', id: close.id })
      port.close()
    } catch (error) {
      closing = false
      checkpointClosing = undefined
      reply({
        type: 'failed',
        id: close.id,
        outcome: 'not-dispatched',
        error: journalSqlFailure(error)
      })
    }
  }
  scheduleNextDrain()
}

function scheduleIdleShrink(): void {
  if (!closing && db) {
    idleShrink.schedule(() => (closing || scheduled || queue.size > 0 ? null : (db ?? null)))
  }
}
function scheduleNextDrain(): void {
  scheduled = false
  // Requests admitted while this drain awaited its commands start the next drain.
  if (queue.size > 0 && db) {
    scheduled = true
    setImmediate(() => {
      void drain()
    })
  } else {
    scheduleIdleShrink()
  }
}
