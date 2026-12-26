import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../../rpc/dispatcher'
import { ORCHESTRATION_METHODS } from '../../../rpc/methods/orchestration/orchestration'
import {
  createBoundRun,
  createDatabase,
  createRuntime,
  driveToLiveIdle,
  LAUNCH_TOKEN,
  PANE_KEY,
  temporaryDirectories,
  TERMINAL_HANDLE
} from './orchestration-mailbox-notification-test-harness'

const PARENT_PANE = '99999999-9999-4999-8999-999999999999:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const FOREIGN_PANE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb:cccccccc-cccc-4ccc-8ccc-cccccccccccc'

describe('a worker terminal that also coordinates a helper Run', () => {
  afterEach(() => {
    vi.useRealTimers()
    for (const directory of temporaryDirectories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  function parentDispatch(
    db: ReturnType<typeof createDatabase>,
    assigneeHandle: string,
    assigneePane: string,
    processIncarnation?: string
  ) {
    const parent = db.runs.createRun({
      objective: 'parent',
      coordinatorHandle: 'term_parent',
      coordinatorPaneKey: PARENT_PANE
    })
    const task = db.tasks.createTask({ spec: 'worker task', runId: parent.id })
    return createRootDispatch(
      db,
      task.id,
      assigneeHandle,
      assigneePane,
      undefined,
      processIncarnation
    )
  }

  function call(runtime: OrcaRuntimeService, method: string, params: Record<string, unknown>) {
    return new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS }).dispatch({
      id: 'req-dispatch-beside-helper',
      authToken: 'test-auth-token',
      method,
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationCompatibilityEvidence: {
        terminalHandle: TERMINAL_HANDLE,
        paneKey: PANE_KEY,
        launchToken: LAUNCH_TOKEN
      },
      params
    })
  }

  function check(runtime: OrcaRuntimeService, params: Record<string, unknown>) {
    return call(runtime, 'orchestration.check', { terminal: TERMINAL_HANDLE, ...params })
  }

  function insertDispatchReply(
    db: ReturnType<typeof createDatabase>,
    dispatchId: string,
    runId: string
  ) {
    return db.messages.insertMessage({
      from: 'term_parent',
      to: `dispatch:${dispatchId}`,
      subject: 'parent reply',
      type: 'status',
      runId
    })
  }

  it('does not type a pointer for a Dispatch owned by another terminal', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-foreign-dispatch-')
    const harness = await createRuntime(db)
    const foreign = parentDispatch(db, 'term_other', FOREIGN_PANE)
    createBoundRun(db, 'helper')
    await driveToLiveIdle(harness.runtime)

    const reply = insertDispatchReply(db, foreign.id, foreign.run_id)
    harness.runtime.notifyMessageArrived(`dispatch:${foreign.id}`, reply.type)
    await vi.advanceTimersByTimeAsync(500)

    const typed = harness.write.mock.calls.map(([, payload]) => String(payload)).join('\n')
    expect(typed).not.toContain(foreign.id)
    db.close()
  })

  it('refuses a named Dispatch this terminal does not own', async () => {
    const db = createDatabase('orca-foreign-dispatch-check-')
    const { runtime } = await createRuntime(db)
    const foreign = parentDispatch(db, 'term_other', FOREIGN_PANE)
    createBoundRun(db, 'helper')

    expect(await check(runtime, { dispatch: foreign.id })).toMatchObject({
      ok: false,
      error: { code: 'consumer_fenced' }
    })
    db.close()
  })
})
