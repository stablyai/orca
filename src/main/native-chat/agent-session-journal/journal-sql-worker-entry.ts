import { JournalForkStages } from './journal-fork-stages'
import { createJournalDeferredIndexController } from './database/journal-deferred-indexes'
import { parentPort, workerData } from 'node:worker_threads'
import type Database from '../../sqlite/sync-database'
import type { JournalLegacyCustody } from './database/journal-legacy-custody'
import { JournalCheckpointOwner } from './database/journal-checkpoint-owner'
import { journalWalWriterRelief } from './database/journal-wal-writer-relief'
import { JournalSqlBatch } from './journal-sql-batch'
import { JournalSqlCommand } from './journal-sql-command'
import type { JournalSqlWriteContext, JournalSqlWriteRequest } from './journal-sql-write-request'
import {
  journalDestinationMatches,
  openJournalSqlWorkerDatabase,
  runJournalSqlWorkerWrites
} from './journal-sql-worker-writes'
import { journalSqlFailure } from './journal-sql-failure'
import type { JournalSqlRequest, JournalSqlResponse } from './journal-sql-protocol'
import { tryFoldJournalTextTails } from './journal-text-tail'
import { installWorkerSendLedger } from '../../worker-threads/worker-send-ledger'
import { JournalSqlQueueClock } from './journal-sql-writer-timing'
import { JournalSqlWriterQueue } from './journal-sql-writer-queue'
import { SqliteIdleShrinkTimer } from '../../sqlite/row-cache/sqlite-idle-shrink-timer'
import { setJournalStoredOutputWrites, settleJournalLazyOutputs } from './journal-stored-output'
import { setJournalTextTailWrites } from './journal-text-tail-writes'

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
    batch = new JournalSqlBatch(db, checkpoint)
    reply({ type: 'ready', readOnly })
    scheduleIdleShrink()
  } catch (error) {
    fault = error
    reply({
      type: 'failed',
      outcome: 'not-dispatched',
      fatal: true,
      error: journalSqlFailure(error)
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
    // A latched malformed page must not be rewritten by folding tails (#71313).
    if (!request.command.enabled && !closing && !readOnly && db && fault === undefined) {
      tryFoldJournalTextTails(db)
    }
    return
  }
  if (request.command.type === 'start-deferred-indexes') {
    if (!closing && fault === undefined) {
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
  let knownRollback = false
  let faultClose: JournalSqlRequest | undefined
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
      deferredIndexes.stop()
    }
    let { responses } = writeResult
    const { rolledBack } = writeResult
    // The file is already malformed. These writes rolled back; retrying them cannot commit.
    knownRollback = fault !== undefined && rolledBack
    // A whole-transaction failure (a full disk) sends each write back alone, so only its cause fails.
    const runMs = performance.now() - startedAt
    if (rolledBack && writes.length > 1 && !knownRollback) {
      for (const request of writes) {
        clock.retried(request.id, runMs)
      }
      queue.retryAlone(writes)
      retried = true
      responses = []
    }
    if (knownRollback) {
      responses = responses.map((response) =>
        response.type === 'failed' ? { ...response, fatal: false } : response
      )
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
    // Queued work never ran. Acknowledge it as not dispatched before the fatal
    // stop, or the owner reports those writes as commits that might have landed.
    if (knownRollback) {
      for (const request of queue.takeAllExceptClose()) {
        reply({
          type: 'failed',
          id: request.id,
          fatal: false,
          outcome: 'not-dispatched',
          error: journalSqlFailure(fault),
          timing: {
            depth,
            ...clock.timing(request, startedAt, 0),
            batch: writes.length,
            walFrames
          }
        })
        clock.forget(request.id)
      }
      if (queue.peek()?.command.type === 'close') {
        faultClose = queue.take()[0]
        if (faultClose) {
          clock.forget(faultClose.id)
        }
      }
      // Done before the fatal stop. The owner otherwise rejects the outstanding
      // close and falls back to killing the worker.
      const shutdown = close ?? faultClose
      if (shutdown) {
        reply({ type: 'done', id: shutdown.id })
      }
      reply({
        type: 'failed',
        fatal: true,
        outcome: 'rolled-back',
        error: journalSqlFailure(fault)
      })
    }
  }
  for (const request of retried ? [] : pending) {
    clock.forget(request.id)
  }
  const shuttingDown = close ?? faultClose
  if (shuttingDown) {
    try {
      if (!readOnly && db && fault === undefined) {
        tryFoldJournalTextTails(db)
      }
      await (checkpointClosing ?? checkpoint?.close())
      db?.close()
      db = undefined
      if (!knownRollback) {
        reply({ type: 'done', id: shuttingDown.id })
      }
      port.close()
    } catch (error) {
      closing = false
      checkpointClosing = undefined
      if (knownRollback) {
        db?.close()
        port.close()
      } else {
        reply({
          type: 'failed',
          id: shuttingDown.id,
          outcome: 'not-dispatched',
          error: journalSqlFailure(error)
        })
      }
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
