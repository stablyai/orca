import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { Automation } from '../../../../../shared/automations/automation-definition'
import { OrchestrationDb } from '../../db/orchestration-db'
import { stopReportId } from '../turn-stops/worker-turn-stop-report'
import {
  noticeUndeliveredSettlement,
  type UndeliveredSettlementDeps
} from './undelivered-settlement-notice'

let db: OrchestrationDb
let deps: UndeliveredSettlementDeps
let notify: Mock<UndeliveredSettlementDeps['notify']>
let runForEvent: Mock<UndeliveredSettlementDeps['runForEvent']>
let automations: Automation[]

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
  notify = vi.fn<UndeliveredSettlementDeps['notify']>()
  runForEvent = vi.fn<UndeliveredSettlementDeps['runForEvent']>().mockResolvedValue(null)
  automations = [listening()]
  deps = { notify, automations: () => automations, runForEvent }
  // The runtime binds this listener in setOrchestrationDb; the settlement notes reach it post-commit.
  db.dispatchSettlementNotice.listener = (dispatchId) =>
    noticeUndeliveredSettlement(db, dispatchId, deps)
})
afterEach(() => {
  db.close()
})

function listening(overrides: Partial<Automation> = {}): Automation {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the notice reads only these fields
  return {
    id: 'auto_1',
    enabled: true,
    bot: { botId: 'bot_1', runsIn: 'new', resultsTo: 'chat' },
    on: [{ id: 'on-rule', source: 'orchestration', event: 'worker_stopped' }],
    ...overrides
  } satisfies Partial<Automation> as Automation
}

/** A ready worker on a Run with a coordinator, as a dispatched task looks before its stop. */
function readyWorker(): { dispatchId: string; runId: string } {
  const run = db.createRun({
    objective: 'ship the change',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  const task = db.createTask({ spec: 'inspect a file', runId: run.id })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: {}
  })
  db.markWorkerDispatchReady(dispatch.id)
  return { dispatchId: dispatch.id, runId: run.id }
}

function stoppedWorker(): { dispatchId: string; runId: string } {
  const worker = readyWorker()
  db.beginWorkerStop(worker.dispatchId, 'epoch_1')
  db.settleWorkerStop(worker.dispatchId)
  return worker
}

/** Let the settlement's post-commit microtask run. */
const settled = () => Promise.resolve()

describe('a Dispatch settled without delivering its outcome', () => {
  it('mails the coordinator once and starts each listening automation', async () => {
    const { dispatchId, runId } = stoppedWorker()
    await settled()

    const id = stopReportId(dispatchId, 'undelivered-settlement')
    expect(db.getMessageById(id)).toMatchObject({
      to_handle: `run:${runId}`,
      type: 'escalation',
      subject: 'Worker stopped without delivering its outcome'
    })
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith(`run:${runId}`, 'escalation')
    expect(runForEvent).toHaveBeenCalledTimes(1)
    expect(runForEvent).toHaveBeenCalledWith(
      'auto_1',
      expect.objectContaining({
        triggerId: 'on-rule',
        source: 'orchestration',
        event: 'worker_stopped',
        key: dispatchId,
        subject: dispatchId
      })
    )

    // A repeat of the same settlement sends no second mail: the stable id already exists.
    noticeUndeliveredSettlement(db, dispatchId, deps)
    expect(notify).toHaveBeenCalledTimes(1)
    expect(db.getMessageById(id)).toBeDefined()
  })

  it('says nothing when the worker delivered its worker_done', async () => {
    const { dispatchId, runId } = readyWorker()
    db.insertMessage({
      from: 'term_worker',
      to: `run:${runId}`,
      subject: 'Done',
      body: 'The change is in.',
      type: 'worker_done',
      runId,
      senderDispatchId: dispatchId
    })
    db.completeDispatch(dispatchId)
    await settled()

    expect(db.getMessageById(stopReportId(dispatchId, 'undelivered-settlement'))).toBeUndefined()
    expect(notify).not.toHaveBeenCalled()
    expect(runForEvent).not.toHaveBeenCalled()
  })

  it('says nothing when a stop report already told the coordinator', async () => {
    const { dispatchId, runId } = readyWorker()
    db.insertMessage({
      id: 'msg_stop_earlier',
      from: 'term_worker',
      to: `run:${runId}`,
      subject: 'Worker stopped',
      type: 'escalation',
      runId,
      senderDispatchId: dispatchId
    })
    db.beginWorkerStop(dispatchId, 'epoch_1')
    db.settleWorkerStop(dispatchId)
    await settled()

    expect(db.getMessageById(stopReportId(dispatchId, 'undelivered-settlement'))).toBeUndefined()
    expect(notify).not.toHaveBeenCalled()
    expect(runForEvent).not.toHaveBeenCalled()
  })

  it('says nothing while the Dispatch is still open', async () => {
    const { dispatchId } = readyWorker()
    noticeUndeliveredSettlement(db, dispatchId, deps)
    await settled()
    expect(notify).not.toHaveBeenCalled()
    expect(runForEvent).not.toHaveBeenCalled()
  })

  it('honours the dispatch filter and the enabled switch', async () => {
    automations = []
    const { dispatchId } = readyWorker()
    automations = [
      listening({ id: 'auto_filtered', on: [rule(['ctx_other'])] }),
      listening({ id: 'auto_disabled', enabled: false }),
      listening({ id: 'auto_matching', on: [rule([dispatchId])] })
    ]
    db.beginWorkerStop(dispatchId, 'epoch_1')
    db.settleWorkerStop(dispatchId)
    await settled()

    expect(notify).toHaveBeenCalledTimes(1)
    expect(runForEvent).toHaveBeenCalledTimes(1)
    expect(runForEvent).toHaveBeenCalledWith(
      'auto_matching',
      expect.objectContaining({ key: dispatchId })
    )
  })
})

function rule(dispatch: string[]) {
  return {
    id: 'on-rule',
    source: 'orchestration' as const,
    event: 'worker_stopped' as const,
    dispatch
  }
}
