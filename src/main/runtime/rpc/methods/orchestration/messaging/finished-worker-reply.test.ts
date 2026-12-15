import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { RpcDispatcher } from '../../../dispatcher'
import { ORCHESTRATION_METHODS } from '../orchestration'

const COORDINATOR_PANE = 'tab_a:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

describe('reply to mail from a worker whose task finished', () => {
  let db: OrchestrationDb
  let dispatcher: RpcDispatcher
  let requests = 0

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    const runtime = new OrcaRuntimeService(null)
    // The worker's terminal is closed: only the coordinator has a live pane.
    const pane = (handle: string) => (handle === 'term_coord' ? COORDINATOR_PANE : null)
    vi.spyOn(runtime, 'getTerminalHandleForPaneKey').mockReturnValue(null)
    vi.spyOn(runtime, 'getLiveTerminalPaneKey').mockImplementation(pane)
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation(pane)
    vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})
    runtime.setOrchestrationDb(db)
    dispatcher = new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })
  })
  afterEach(() => db.close())

  function call(method: string, params: Record<string, unknown>) {
    requests += 1
    return dispatcher.dispatch({
      id: `call_${requests}`,
      authToken: 'local',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: `request_${requests}`,
      method,
      params
    })
  }

  it('refuses as dispatch_inactive, not terminal_not_found, and stores nothing', async () => {
    const run = db.createRun({
      objective: 'Ship it',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: COORDINATOR_PANE
    })
    const task = db.createTask({ spec: 'say hello', runId: run.id })
    const dispatch = createRootDispatch(db, task.id, 'term_worker')
    const fromWorker = (type: string, extra: Record<string, unknown> = {}) =>
      call('orchestration.send', {
        from: 'term_worker',
        to: 'term_coord',
        subject: type,
        type,
        payload: JSON.stringify({ taskId: task.id, dispatchId: dispatch.id, ...extra })
      })
    const escalation = await fromWorker('escalation')
    expect(escalation).toMatchObject({ ok: true })
    await expect(fromWorker('worker_done', { outcome: 'succeeded' })).resolves.toMatchObject({
      ok: true
    })
    expect(db.getDispatchContextById(dispatch.id)?.status).toBe('completed')
    const messagesBefore = db.db.prepare('SELECT COUNT(*) AS n FROM messages').get()

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a successful send's receipt.
    const escalationId = (escalation as { result: { message: { id: string } } }).result.message.id
    await expect(
      call('orchestration.reply', { id: escalationId, body: 'ok', from: 'term_coord' })
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code: 'dispatch_inactive',
        message: expect.stringContaining(`(Dispatch ${dispatch.id}) has ended`),
        data: { followUp: { kind: 'worker_start' } }
      }
    })
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM messages').get()).toEqual(messagesBefore)
  })
})
