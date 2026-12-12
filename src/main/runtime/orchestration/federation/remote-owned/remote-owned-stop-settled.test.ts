import { afterEach, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY
} from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { WorkerStartParams } from '../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { readServerOwnedWorker } from '../../../../bots/bot-work-server-owned-worker'
import { peerCoordinatorCaller } from '../../addressing/orchestration-caller-identity'
import { startWorker } from '../../../rpc/methods/orchestration/worker/worker-start-method'
import {
  createWorkerReleaseFixture,
  isStartReceipt
} from '../../../rpc/methods/orchestration/worker/release/worker-release.test-fixture'
import { getRemoteDispatch } from '../../db/remote-owned/remote-dispatch-records'
import { getRemoteRunLink } from '../../db/remote-owned/remote-run-links'
import type { OrchestrationWorkerServer } from '../environment-transport'
import { startRemoteOwnedWorker } from './remote-owned-start'
import { stopRemoteWorker } from './remote-owned-stop'

afterEach(() => vi.restoreAllMocks())

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_server',
  name: 'server',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}

it("records a server-owned worker as finished when the server's stop proves it already settled", async () => {
  const home = createWorkerReleaseFixture()
  const server = createWorkerReleaseFixture()
  try {
    vi.spyOn(home.runtime, 'ensureOrchestrationFederationRelay').mockImplementation(() => {})
    vi.spyOn(home.runtime, 'resolveOrchestrationWorkerServer').mockResolvedValue(SERVER)
    vi.spyOn(home.runtime, 'callOrchestrationWorkerServer').mockImplementation(
      async (_env, method, payload, _timeout, meta) => {
        if (method === 'status.get') {
          return {
            runtimeId: 'rt_server',
            capabilities: [
              ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
              ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY
            ]
          }
        }
        if (method === 'orchestration.workerStop') {
          // The worker finished there; its worker_state item never reached this Orca's pull.
          const dispatchId = Object(payload).dispatch
          return { dispatchId, state: 'succeeded', alreadySettled: true, processAction: 'none' }
        }
        const caller = peerCoordinatorCaller(
          server.db.admitPeerRun({
            peerFingerprint: 'fp_home',
            peerRun: meta!.orchestrationPeerRun!
          })
        )
        return startWorker(WorkerStartParams.parse({ ...Object(payload), from: caller.address }), {
          runtime: server.runtime,
          orchestrationCaller: caller
        })
      }
    )
    const started = await startRemoteOwnedWorker(
      home.runtime,
      WorkerStartParams.parse({
        from: 'term_coord',
        on: 'server',
        worktree: 'id:repo::worktree',
        spec: 'remote work',
        agent: 'codex'
      }),
      { runtime: home.runtime },
      'req_start'
    )
    if (!isStartReceipt(started)) {
      throw new Error('expected a start receipt from the server')
    }
    const record = getRemoteDispatch(home.db, started.dispatchId)!
    const link = getRemoteRunLink(home.db, record.conversation_id)!
    expect((await readServerOwnedWorker(home.runtime, started.dispatchId))?.state).toBe('working')

    await stopRemoteWorker(home.runtime, link, started.dispatchId, undefined)

    expect((await readServerOwnedWorker(home.runtime, started.dispatchId))?.state).toBe('completed')
  } finally {
    home.db.close()
    server.db.close()
  }
})
