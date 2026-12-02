import { expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from '../../../../sqlite/sync-database'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { deferred } from '../../../../acp/process/testing/acp-scripted-agent.test-support'
import { observeChatWorkerWorking } from './chat-worker-turn-stops'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { SESSION, startWorker } from './chat-worker-exit-reporting.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  cancelChatWorkerTurnRecovery,
  restoreChatWorkerTurnRecoveries
} from './chat-worker-turn-failure-recovery'
import { workerTurnRecoveryPage } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-worker-turns'
import { journalDomainDatabasePath } from '../../../../native-chat/agent-session-journal/database/journal-host-database'

it.each([false, true])('settles an unrecoverable provider failure (paired: %s)', async (paired) => {
  const worker = await startWorker({ paired })
  await worker.finishOnFailure(agentSessionFailureFact('providerResponseFailed'))

  const reports = await worker.readReports()
  if (paired) {
    expect(worker.relayed()).toMatchObject([{ kind: 'worker_done' }])
    return
  }
  expect(reports).toMatchObject([
    { dispatchId: worker.dispatch.id, failureKind: 'providerResponseFailed', outcome: 'failed' }
  ])
  expect(worker.database.getDispatchContextById(worker.dispatch.id)?.status).toBe('failed')
  expect(worker.database.getWorkerDispatch(worker.dispatch.id)?.state).toBe('failed')
  expect(worker.database.getTask(worker.task.id)?.status).toBe('failed')
})

it.each([false, true])(
  'ignores a failed turn once a newer turn starts (paired: %s)',
  async (paired) => {
    const reading = deferred<void>()
    const finishRead = deferred<void>()
    let holdNext = true
    const worker = await startWorker({
      paired,
      readFailure: (failure) => {
        if (!holdNext) {
          return failure
        }
        holdNext = false
        return {
          ...failure,
          read: async () => {
            const snapshot = await failure.read()
            reading.resolve(undefined)
            await finishRead.promise
            return snapshot
          }
        }
      }
    })
    observeChatWorkerWorking(SESSION, worker.deps)
    try {
      await worker.finishOnFailure(agentSessionFailureFact('providerResponseFailed'))
      await reading.promise
      if (paired) {
        // The status projection never left "working".
        await worker.startNextTurn('next')
      } else {
        // A resumable failure of the newer turn leaves a "request:" presence fence.
        await worker.finishOnFailure(agentSessionFailureFact('providerUnavailable'), 'next')
        await worker.reports[1]
        expect(readWorkerPresence(worker.database, worker.dispatch.id)?.fence).toMatch(/^request:/)
      }
    } finally {
      finishRead.resolve(undefined)
    }
    const reports = await worker.readReports()
    if (paired) {
      expect(worker.relayed()).toEqual([])
    } else {
      expect(reports).toMatchObject([{ failureKind: 'providerUnavailable' }])
      expect(worker.database.getDispatchContextById(worker.dispatch.id)?.status).toBe('dispatched')
    }
  }
)

const diskFull = () =>
  Object.assign(new Error('database or disk is full'), { code: 'ERR_SQLITE_ERROR', errcode: 13 })

it.each([
  { fault: 'locked', paired: false, superseded: false },
  { fault: 'locked', paired: true, superseded: false },
  { fault: 'locked', paired: false, superseded: true },
  { fault: 'full', paired: false, superseded: false },
  { fault: 'full', paired: true, superseded: false },
  { fault: 'full', paired: false, superseded: true }
])(
  'recovers the saved Dispatch after journal reopen ($fault, paired: $paired, superseded: $superseded)',
  async ({ fault, paired, superseded }) => {
    const worker = await startWorker({ paired })
    const firstWrite = deferred<void>()
    const exec = worker.database.db.exec.bind(worker.database.db)
    const locked = () => {
      firstWrite.resolve(undefined)
      throw fault === 'locked' ? new Error('database is locked') : diskFull()
    }
    const writes = paired
      ? vi.spyOn(worker.database, 'enqueueFederationRelay').mockImplementation(locked)
      : vi.spyOn(worker.database.db, 'exec').mockImplementation((sql) => {
          if (sql === 'BEGIN IMMEDIATE') {
            locked()
          }
          return exec(sql)
        })
    await worker.finishOnFailure(agentSessionFailureFact('providerResponseFailed'))
    await firstWrite.promise
    if (superseded) {
      await worker.startNextTurn('newer')
    }
    cancelChatWorkerTurnRecovery(worker.database)
    await worker.reports[0]
    const previousHost = worker.current.host
    await worker.current.quitRestartHostProcess(true)
    const host = worker.current.host
    expect(host).not.toBe(previousHost)
    expect(host.deps.journalDatabase).not.toBe(previousHost.deps.journalDatabase)
    setStructuredAgentSessionHost(host)
    const debt = await workerTurnRecoveryPage(host.deps.journalDatabase, '')
    expect(debt.map(({ dispatchId }) => dispatchId)).toEqual(superseded ? [] : [worker.dispatch.id])
    const older = new Database(journalDomainDatabasePath(worker.current.root), { readonly: true })
    try {
      expect(older.pragma('user_version', { simple: true })).toBe(2)
      expect(
        older
          .prepare('SELECT session_id FROM agent_session_records WHERE session_id = ?')
          .get(SESSION)
      ).toEqual({ session_id: SESSION })
    } finally {
      older.close()
    }
    writes.mockRestore()
    await restoreChatWorkerTurnRecoveries(host)
    const mail = await worker.readReports()
    if (paired) {
      expect(worker.relayed()).toMatchObject([{ kind: 'worker_done' }])
    } else if (superseded) {
      expect(mail).toEqual([])
      expect(worker.database.getDispatchContextById(worker.dispatch.id)?.status).toBe('dispatched')
    } else {
      expect(mail).toMatchObject([{ dispatchId: worker.dispatch.id, outcome: 'failed' }])
      expect(worker.database.getDispatchContextById(worker.dispatch.id)?.status).toBe('failed')
    }
    expect(await workerTurnRecoveryPage(host.deps.journalDatabase, '')).toEqual([])
  }
)

it.each([false, true])(
  'backs off from a real SQLite lock and respects newer turns (superseded: %s)',
  async (superseded) => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-worker-failure-'))
    const dbPath = join(dir, 'orchestration.db')
    const worker = await startWorker({ dbPath })
    const locker = new Database(dbPath)
    try {
      const exec = worker.database.db.exec.bind(worker.database.db)
      const firstWrite = deferred<void>()
      const busyTimeouts: unknown[] = []
      const leave = vi.spyOn(worker.deps, 'notify')
      vi.spyOn(worker.database.db, 'exec').mockImplementation((sql: string) => {
        if (sql === 'BEGIN IMMEDIATE') {
          busyTimeouts.push(worker.database.db.pragma('busy_timeout', { simple: true }))
          firstWrite.resolve(undefined)
        }
        return exec(sql)
      })
      locker.exec('BEGIN IMMEDIATE')
      await worker.finishOnFailure(agentSessionFailureFact('providerResponseFailed'))
      await firstWrite.promise
      expect(busyTimeouts).toEqual([0])
      expect(worker.database.db.pragma('busy_timeout', { simple: true })).toBe(5000)
      expect(leave).not.toHaveBeenCalled()
      expect(worker.database.getDispatchContextById(worker.dispatch.id)?.status).toBe('dispatched')
      if (superseded) {
        await worker.startNextTurn('next')
        await worker.reports[0]
      }
      locker.exec('ROLLBACK')

      const reports = await worker.readReports()
      if (superseded) {
        expect(busyTimeouts).toEqual([0])
        expect(reports).toEqual([])
      } else {
        expect(busyTimeouts).toEqual([0, 0])
        expect(reports).toMatchObject([
          { failureKind: 'providerResponseFailed', outcome: 'failed' }
        ])
        expect(leave).toHaveBeenCalledTimes(1)
      }
    } finally {
      locker.close()
      worker.closeDatabase()
      rmSync(dir, { recursive: true, force: true })
    }
  }
)

it('drops a disk-full failure cleanly when the journal cannot save it either', async () => {
  const worker = await startWorker()
  const journalWrite = deferred<void>()
  let full = false
  const settle = vi
    .spyOn(worker.database, 'settleWorkerReportInTransaction')
    .mockImplementation(() => {
      full = true
      throw diskFull()
    })
  const journal = worker.journal.database
  const serialize = journal.serialize.bind(journal)
  const journalFull = vi.spyOn(journal, 'serialize').mockImplementation((sessionId, run) => {
    if (!full) {
      return serialize(sessionId, run)
    }
    journalWrite.resolve(undefined)
    return Promise.reject(diskFull())
  })
  await worker.finishOnFailure(agentSessionFailureFact('providerResponseFailed'))
  await journalWrite.promise
  cancelChatWorkerTurnRecovery(worker.database)
  try {
    await expect(worker.readReports()).resolves.toEqual([])
  } finally {
    journalFull.mockRestore()
  }
  expect(settle).toHaveBeenCalledTimes(1)
  expect(worker.database.getDispatchContextById(worker.dispatch.id)?.status).toBe('dispatched')
  expect(await workerTurnRecoveryPage(worker.current.host.deps.journalDatabase, '')).toEqual([])
})
