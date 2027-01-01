import { afterEach, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY
} from '#shared/orchestration/orchestration-runtime-capabilities'
import { WorkerStartParams } from '#shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { createWorkerReleaseFixture } from '../../rpc/methods/orchestration/worker/release/worker-release.test-fixture'
import { startFederatedWorker } from './federated-worker-start'

afterEach(() => vi.restoreAllMocks())

it('refuses an explicit worker role on a legacy server that does not advertise it', async () => {
  const fixture = createWorkerReleaseFixture()
  const calls: string[] = []
  try {
    vi.spyOn(
      fixture.runtime.parts.orchestration,
      'resolveOrchestrationWorkerServer'
    ).mockResolvedValue({
      environmentId: 'env_old',
      name: 'old-server',
      peerFingerprint: 'fp_old',
      homePeerFingerprint: 'fp_home',
      pairingRevision: 1
    })
    vi.spyOn(
      fixture.runtime.parts.orchestration,
      'callOrchestrationWorkerServer'
    ).mockImplementation(async (_environmentId, method) => {
      calls.push(method)
      return {
        runtimeId: 'runtime_old',
        capabilities: [
          ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
          ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY
        ]
      }
    })

    await expect(
      startFederatedWorker({
        params: WorkerStartParams.parse({
          from: 'term_coord',
          on: 'old-server',
          worktree: 'id:repo::worktree',
          agent: 'codex',
          spec: 'Review the redirect fix',
          kind: 'reviewer'
        }),
        runtime: fixture.runtime,
        db: fixture.db,
        bindRunId: () => fixture.activeRunId,
        taskDeps: undefined,
        orchestrationMutation: {
          callerFingerprint: 'fp',
          requestId: 'req',
          method: 'orchestration.workerStart',
          payloadHash: 'hash'
        }
      })
    ).rejects.toMatchObject({ code: 'capability_unsupported' })
    expect(calls).toEqual(['status.get'])
    expect(fixture.db.db.prepare('SELECT COUNT(*) AS n FROM dispatch_contexts').get()).toEqual({
      n: 0
    })
    expect(fixture.db.db.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 0 })
  } finally {
    fixture.db.close()
  }
})
