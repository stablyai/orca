import { afterEach, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY
} from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { WorkerStartParams } from '../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { peerCoordinatorCaller } from '../../addressing/orchestration-caller-identity'
import { startWorker } from '../../../rpc/methods/orchestration/worker/worker-start-method'
import { createWorkerReleaseFixture } from '../../../rpc/methods/orchestration/worker/release/worker-release.test-fixture'
import type { OrchestrationWorkerServer } from '../environment-transport'
import { startRemoteOwnedWorker } from './remote-owned-start'

afterEach(() => vi.restoreAllMocks())

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_server',
  name: 'x8',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}

it('worker-start --on returns the server refusal for its own limit, structured, with nothing started', async () => {
  const home = createWorkerReleaseFixture()
  const server = createWorkerReleaseFixture()
  try {
    // The server's own limit, already reached by a worker its own coordinator started there.
    vi.spyOn(server.runtime, 'getOrchestrationWorkerCapacity').mockReturnValue({
      maxLive: 1,
      perRepo: {}
    })
    await server.startWorker()
    vi.mocked(server.runtime.createTerminal).mockClear()
    const serverDispatches = server.db.db
      .prepare('SELECT count(*) AS n FROM dispatch_contexts')
      .get()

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

    const refused = await startRemoteOwnedWorker(
      home.runtime,
      WorkerStartParams.parse({
        spec: 'work on x8',
        from: 'term_coord',
        on: 'x8',
        worktree: 'id:repo::worktree',
        agent: 'codex'
      }),
      { runtime: home.runtime },
      'request-capacity'
    ).catch((error: unknown) => error)

    expect(refused).toMatchObject({
      code: 'capacity_exceeded',
      data: { effectsApplied: false, live: 1, maxLive: 1, server: 'x8' }
    })
    expect(server.runtime.createTerminal).not.toHaveBeenCalled()
    expect(server.db.db.prepare('SELECT count(*) AS n FROM dispatch_contexts').get()).toEqual(
      serverDispatches
    )
    // As for any refusal by the server: its reservation here is freed and the Task it created failed.
    expect(home.db.db.prepare('SELECT count(*) AS n FROM remote_placements').get()).toEqual({
      n: 0
    })
    expect(home.db.db.prepare("SELECT status FROM tasks WHERE spec = 'work on x8'").get()).toEqual({
      status: 'failed'
    })
  } finally {
    home.db.close()
    server.db.close()
  }
})
