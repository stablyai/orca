import { afterEach, describe, expect, it, vi } from 'vitest'
import { isOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import type { OrchestrationSessionCaller } from '../../addressing/orchestration-caller-identity'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { structuredWorkerProcessIncarnation } from '../../terminal-authority/structured-sessions/structured-worker-incarnation'
import { createOrchestrationRpcHarness } from '../../../rpc/methods/orchestration/rpc-test-harness'

const SESSION_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_SESSION_ID = '22222222-2222-4222-8222-222222222222'
const HANDLE = 'structworker_11111111-1111-4111-8111-111111111111'
const PANE_KEY = `chat:${SESSION_ID}:33333333-3333-4333-8333-333333333333`
const INCARNATION = structuredWorkerProcessIncarnation(SESSION_ID)

describe('structured worker follow-up report', () => {
  const harness = createOrchestrationRpcHarness()

  afterEach(() => {
    harness.cleanup()
    vi.restoreAllMocks()
  })

  function setupFollowUp() {
    const { db, runtime, ctx } = harness.setup()
    vi.spyOn(runtime.parts.mail, 'notifyMessageArrived').mockImplementation(() => {})
    const first = db.tasks.createTask({ spec: 'first assignment' })
    const firstDispatch = createRootDispatch(db, first.id, HANDLE, PANE_KEY, undefined, INCARNATION)
    db.dispatchCompletion.completeDispatch(firstDispatch.id)
    const followUp = db.tasks.createTask({ spec: 'follow-up assignment' })
    const followUpDispatch = createRootDispatch(
      db,
      followUp.id,
      HANDLE,
      PANE_KEY,
      undefined,
      INCARNATION
    )
    db.db
      .prepare('UPDATE dispatch_contexts SET follow_up_of_dispatch_id = ? WHERE id = ?')
      .run(firstDispatch.id, followUpDispatch.id)
    const send = (
      params: { type: string; subject: string; payload: string },
      sessionId = SESSION_ID
    ) => {
      if (!isOrcaSessionId(sessionId)) {
        throw new Error('fixture session id must be a valid Orca session id')
      }
      const orchestrationCaller: OrchestrationSessionCaller = {
        address: HANDLE,
        terminalHandle: HANDLE,
        paneKey: PANE_KEY,
        orcaSessionId: sessionId,
        sessionId,
        workspaceId: 'repo::/repo'
      }
      return harness.call(
        'orchestration.send',
        { from: HANDLE, ...params },
        { ...ctx, orchestrationCaller }
      )
    }
    return { db, first, followUp, followUpDispatch, send }
  }

  it('refuses a verified session whose report names a Task outside its follow-up chain', async () => {
    const { db, followUpDispatch, send } = setupFollowUp()
    const unrelated = db.tasks.createTask({ spec: 'unrelated assignment' })

    const report = await send({
      type: 'worker_done',
      subject: 'Done',
      payload: JSON.stringify({
        taskId: unrelated.id,
        dispatchId: followUpDispatch.id,
        outcome: 'succeeded'
      })
    })

    expect(report).toMatchObject({
      lifecycle: { action: 'rejected', code: 'task_dispatch_mismatch' }
    })
    expect(db.dispatches.getDispatchContextById(followUpDispatch.id)?.status).toBe('dispatched')
  })

  it('refuses a report from a session that is not the process its Dispatch started', async () => {
    const { db, followUp, followUpDispatch, send } = setupFollowUp()

    const report = await send(
      {
        type: 'worker_done',
        subject: 'Done',
        payload: JSON.stringify({
          taskId: followUp.id,
          dispatchId: followUpDispatch.id,
          outcome: 'succeeded'
        })
      },
      OTHER_SESSION_ID
    )

    expect(report).toMatchObject({ lifecycle: { action: 'rejected' } })
    expect(db.dispatches.getDispatchContextById(followUpDispatch.id)?.status).toBe('dispatched')
  })
})
