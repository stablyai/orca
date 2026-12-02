import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { parseFederatedLifecycle } from '../../legacy-remote-home/federation-sync-message'
import { observeWorker } from './worker-presence-report'
import {
  endsWorkerAttempt,
  settleFailedWorkerTurn,
  turnFailureReportId
} from './worker-turn-failure-settlement'
import type { WorkerRequestError } from './worker-turn-stop-report'

const HANDLE = 'term_worker'
const PANE = 'tab_worker:22222222-2222-4222-8222-222222222222'
let db: OrchestrationDb | undefined

afterEach(() => {
  db?.close()
  db = undefined
})

const failed: WorkerRequestError = {
  text: 'The connection to the provider closed before its reply finished.',
  kind: 'providerResponseFailed',
  facts: { failureKind: 'providerResponseFailed', requestId: 'turn-1' }
}

function startWorker() {
  const database = new OrchestrationDb(':memory:')
  db = database
  const run = database.createRun({
    objective: 'review a change',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  const task = database.createTask({ spec: 'review the diff', runId: run.id })
  const { dispatch } = database.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: {}
  })
  database.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: HANDLE,
    paneKey: PANE,
    processIncarnation: 'proc-1',
    hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
    worktreeId: 'wt-1',
    terminalOwnership: 'created',
    effects: [],
    setupState: 'not_applicable'
  })
  database.markWorkerDispatchReady(dispatch.id)
  const woken: string[] = []
  const deps = {
    getDb: () => database,
    notify: (handle: string) => void woken.push(handle),
    isWaitingForMail: () => false
  }
  const current = () => database.getDispatchContextById(dispatch.id)!
  const target = () => ({ kind: 'local' as const, dispatch: current() })
  return { database, run, task, dispatchId: dispatch.id, deps, woken, current, target }
}

const failure = (turnKey = 'proc-1:1000') => ({ from: HANDLE, turnKey, requestError: failed })

describe('settleFailedWorkerTurn', () => {
  it('ends the attempt only on a provider failure whose retries are spent', () => {
    expect(endsWorkerAttempt({ kind: 'providerResponseFailed' })).toBe(true)
    for (const kind of ['usageLimitReached', 'providerUnavailable', 'cancelled', 'restartFailed']) {
      expect(endsWorkerAttempt({ kind })).toBe(false)
    }
    expect(endsWorkerAttempt({})).toBe(false)
  })

  it('settles the exact attempt as failed and wakes its coordinator once, with one timestamp', () => {
    const { database, task, dispatchId, deps, woken, current, target } = startWorker()

    expect(settleFailedWorkerTurn(database, target(), failure(), deps)).toBe('settled')

    expect(current().status).toBe('failed')
    expect(database.getWorkerDispatch(dispatchId)?.state).toBe('failed')
    expect(database.getTask(task.id)?.status).toBe('failed')
    const mail = database.getMessageById(turnFailureReportId(dispatchId, 'proc-1:1000'))!
    expect(mail.type).toBe('escalation')
    expect(mail.body).toContain('Its Dispatch is closed as failed.')
    expect(woken).toEqual([mail.to_handle])
    const payload = JSON.parse(mail.payload!)
    const record = JSON.parse(current().last_failure!)
    expect(payload).toMatchObject({ dispatchId, outcome: 'failed' })
    expect(record).toMatchObject({ messageId: mail.id, outcome: 'failed' })
    expect(record.completedAt).toBe(payload.failedAt)
    expect(
      database.db
        .prepare('SELECT report_id, reason FROM worker_dock_facts WHERE dispatch_id = ?')
        .get(dispatchId)
    ).toEqual({ report_id: mail.id, reason: mail.body.slice(0, 512) })
  })

  it('replays the same failure 100 times with one settlement, one mail and no further writes', () => {
    const { database, deps, woken, target } = startWorker()
    const settle = vi.spyOn(database, 'settleWorkerReportInTransaction')
    const exec = vi.spyOn(database.db, 'exec')
    const first = target()
    expect(settleFailedWorkerTurn(database, first, failure(), deps)).toBe('settled')
    const writes = database.db.prepare('SELECT total_changes() AS n').get()
    const transactions = exec.mock.calls.length
    for (let i = 0; i < 100; i++) {
      expect(settleFailedWorkerTurn(database, first, failure(), deps)).toBe('settled')
    }
    expect(database.db.prepare('SELECT total_changes() AS n').get()).toEqual(writes)
    expect(exec.mock.calls).toHaveLength(transactions)
    expect(settle).toHaveBeenCalledTimes(1)
    expect(woken).toHaveLength(1)
    expect(
      database.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE from_handle = ?').get(HANDLE)
    ).toEqual({ n: 1 })
  })

  it('lets a later presence change neither drop nor repeat the settled failure', () => {
    const { database, dispatchId, deps, current, target } = startWorker()
    observeWorker(database, target(), { presence: 'working' }, deps)
    const before = readWorkerPresence(database, dispatchId)
    settleFailedWorkerTurn(database, target(), failure(), deps)
    // Nothing owed rides on the presence row, so older builds have no pending notice to lose.
    expect(readWorkerPresence(database, dispatchId)).toEqual(before)

    observeWorker(database, target(), { presence: 'working', newTurn: true }, deps)
    observeWorker(
      database,
      target(),
      {
        presence: 'at-rest',
        fence: 'proc-1:2000',
        legacyStopKey: `${PANE}:2000`,
        rest: { from: HANDLE, reason: 'finished', lastOutput: 'done' }
      },
      deps
    )
    expect(current().status).toBe('failed')
    expect(database.getMessageById(turnFailureReportId(dispatchId, 'proc-1:1000'))).toBeDefined()
  })

  it('leaves a stop the coordinator asked for, and a lead with live helpers, open', () => {
    const stopped = startWorker()
    stopped.database.db
      .prepare("UPDATE worker_dispatches SET state = 'stopping' WHERE dispatch_id = ?")
      .run(stopped.dispatchId)
    expect(
      settleFailedWorkerTurn(stopped.database, stopped.target(), failure(), stopped.deps)
    ).toBe('refused')
    expect(stopped.current().status).not.toBe('failed')
    stopped.database.close()

    const lead = startWorker()
    vi.spyOn(lead.database, 'hasOpenHelperDispatch').mockReturnValue(true)
    expect(settleFailedWorkerTurn(lead.database, lead.target(), failure(), lead.deps)).toBe(
      'refused'
    )
    expect(lead.current().status).not.toBe('failed')
  })

  it('settles nothing when its mail cannot be written, so the rest report still tells it', () => {
    const { database, dispatchId, deps, current, target } = startWorker()
    vi.spyOn(database, 'insertMessage').mockImplementation(() => {
      throw new Error('disk full')
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(settleFailedWorkerTurn(database, target(), failure(), deps)).toBe('refused')
    expect(current().status).not.toBe('failed')
    expect(database.getWorkerDispatch(dispatchId)?.state).toBe('ready')
  })

  it("relays a paired server worker's failure as a worker_done its Run home settles by", () => {
    const database = new OrchestrationDb(':memory:')
    db = database
    database.createRemoteDispatchAttachment({
      dispatchId: 'dsp_remote',
      taskId: 'task_remote',
      homePeerFingerprint: 'peer-home',
      protocolVersion: 99,
      runtimeEpoch: 'epoch-1',
      mutationReceipt: {
        callerFingerprint: 'peer-home',
        requestId: 'req-1',
        method: 'attach',
        payloadHash: 'hash'
      }
    })
    database.recordRemoteAttachmentStage({
      dispatchId: 'dsp_remote',
      stage: 'ready',
      state: 'ready'
    })
    const attachment = database.getRemoteDispatchAttachment('dsp_remote')!
    const deps = { notify: () => {} }
    expect(settleFailedWorkerTurn(database, { kind: 'remote', attachment }, failure(), deps)).toBe(
      'settled'
    )
    const changes = database.db.prepare('SELECT total_changes() AS n').get()
    const exec = vi.spyOn(database.db, 'exec')
    for (let i = 0; i < 100; i++) {
      expect(
        settleFailedWorkerTurn(database, { kind: 'remote', attachment }, failure(), deps)
      ).toBe('settled')
    }
    expect(database.db.prepare('SELECT total_changes() AS n').get()).toEqual(changes)
    expect(exec).not.toHaveBeenCalled()
    const items = database.listFederationRelay({
      dispatchId: 'dsp_remote',
      direction: 'to_home',
      afterSequence: 0
    })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      kind: 'worker_done',
      message_id: turnFailureReportId('dsp_remote', 'proc-1:1000')
    })
    const relayed = JSON.parse(items[0]!.payload)
    expect(
      parseFederatedLifecycle(relayed, items[0]!.message_id, 'dsp_remote', 'task_remote')
    ).toMatchObject({ kind: 'worker_report', outcome: 'failed' })
  })
  it("leaves a paired server worker's unconfirmed stop to its own outcome", () => {
    const database = new OrchestrationDb(':memory:')
    db = database
    database.createRemoteDispatchAttachment({
      dispatchId: 'dsp_remote',
      taskId: 'task_remote',
      homePeerFingerprint: 'peer-home',
      protocolVersion: 99,
      runtimeEpoch: 'epoch-1',
      mutationReceipt: {
        callerFingerprint: 'peer-home',
        requestId: 'req-1',
        method: 'attach',
        payloadHash: 'hash'
      }
    })
    database.recordRemoteAttachmentStage({
      dispatchId: 'dsp_remote',
      stage: 'stopping',
      state: 'stop_unknown'
    })
    const attachment = database.getRemoteDispatchAttachment('dsp_remote')!
    expect(
      settleFailedWorkerTurn(database, { kind: 'remote', attachment }, failure(), {
        notify: () => {}
      })
    ).toBe('refused')
    expect(
      database.listFederationRelay({
        dispatchId: 'dsp_remote',
        direction: 'to_home',
        afterSequence: 0
      })
    ).toEqual([])
  })
})
