import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openRemoteRunLink } from '../../../orchestration/db/remote-owned/remote-run-links'
import { adoptRemoteAttempt } from '../../../orchestration/db/remote-owned/remote-placements'
import { getRemoteDispatch } from '../../../orchestration/db/remote-owned/remote-dispatch-records'
import type { OrchestrationWorkerServer } from '../../../orchestration/federation/environment-transport'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import {
  createSessionCallerHarness,
  orchestrationRequest,
  resultOf,
  SESSION_X,
  type SessionCallerHarness
} from './session.test-fixture'

const hostRef = vi.hoisted((): { current: unknown } => ({ current: null }))
vi.mock(
  '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  () => ({
    getStructuredAgentSessionHost: () => hostRef.current,
    onStructuredAgentSessionHostChanged: () => () => {}
  })
)

// The coordinator (session X) runs on this Orca (coordinator-host). It placed a worker on worker-host, which then rebooted.
const WORKER_HOST: OrchestrationWorkerServer = {
  environmentId: 'env_worker',
  name: 'worker-host',
  peerFingerprint: 'fp_worker',
  homePeerFingerprint: 'fp_coord',
  pairingRevision: 1
}

let harness: SessionCallerHarness
let dispatchId: string
const callWorker = vi.fn()

beforeEach(() => {
  harness = createSessionCallerHarness(hostRef)
  const run = harness.db.createRun({
    objective: 'remote',
    coordinatorHandle: 'term_coord',
    coordinatorPaneKey: 'tab:leaf'
  })
  const link = openRemoteRunLink(harness.db, run.id, WORKER_HOST)
  dispatchId = 'ctx_on_worker'
  adoptRemoteAttempt(harness.db, link, { taskId: 'task_on_worker', dispatchId, worktreeId: 'wt_1' })
  vi.spyOn(harness.runtime, 'resolveOrchestrationWorkerServer').mockResolvedValue(WORKER_HOST)
  vi.spyOn(harness.runtime, 'callOrchestrationWorkerServer').mockImplementation(callWorker)
  vi.spyOn(harness.runtime, 'readMachineName').mockReturnValue('coordinator-host')
  callWorker.mockReset()
})

afterEach(() => {
  harness.close()
  vi.restoreAllMocks()
})

describe('abandoning a worker on a paired server whose host restarted', () => {
  it('runs from the coordinator’s own Orca with its session id, forwarded as the Run’s coordinator', async () => {
    callWorker.mockResolvedValue({
      dispatchId,
      state: 'abandoned',
      alreadySettled: false,
      processAction: 'none',
      warning: 'Possibly-live resources were retained; no process was stopped or deleted.',
      residualResources: []
    })

    const result = resultOf(
      await harness.dispatch(
        orchestrationRequest(
          'orchestration.workerAbandon',
          { dispatch: dispatchId },
          { sessionId: SESSION_X }
        )
      )
    )

    expect(result).toMatchObject({ dispatchId, state: 'abandoned' })
    expect(callWorker).toHaveBeenCalledWith(
      WORKER_HOST.environmentId,
      'orchestration.workerAbandon',
      { dispatch: dispatchId },
      expect.any(Number),
      expect.objectContaining({ orchestrationPeerRun: expect.anything() }),
      expect.anything()
    )
  })

  it('settles the Task here when the server does not answer, without dropping the session id', async () => {
    callWorker.mockRejectedValue(
      new OrchestrationError('remote_runtime_unavailable', 'connect ECONNREFUSED')
    )

    const result = resultOf(
      await harness.dispatch(
        orchestrationRequest(
          'orchestration.workerAbandon',
          { dispatch: dispatchId },
          { sessionId: SESSION_X }
        )
      )
    )

    expect(result).toMatchObject({ dispatchId, state: 'abandoned', processAction: 'none' })
    expect(getRemoteDispatch(harness.db, dispatchId)?.task_settled_here).toBeTruthy()
  })

  it('stays refused on the server for a session from another host, and names the route that works', async () => {
    const response = await harness.dispatchStreaming(
      orchestrationRequest(
        'orchestration.workerAbandon',
        { dispatch: dispatchId },
        { sessionId: SESSION_X }
      ),
      'device_coord'
    )

    expect(response).toMatchObject({
      ok: false,
      error: {
        code: 'session_caller_host_boundary',
        message: expect.stringContaining(
          'run the same command on your own Orca without --environment'
        )
      }
    })
    expect(callWorker).not.toHaveBeenCalled()
    expect(getRemoteDispatch(harness.db, dispatchId)?.task_settled_here).toBeFalsy()
  })

  it('adds no Dispatch hint to a paired refusal that names no Dispatch', async () => {
    const response = await harness.dispatchStreaming(
      orchestrationRequest('orchestration.check', {}, { sessionId: SESSION_X }),
      'device_coord'
    )

    expect(response).toMatchObject({
      ok: false,
      error: { code: 'session_caller_host_boundary' }
    })
    expect(JSON.stringify(response)).not.toContain('without --environment')
  })
})
