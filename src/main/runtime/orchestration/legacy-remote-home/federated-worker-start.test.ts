import { afterEach, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_START_KIND_RUNTIME_CAPABILITY
} from '#shared/orchestration/orchestration-runtime-capabilities'
import { WorkerStartParams } from '#shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { createWorkerReleaseFixture } from '../../rpc/methods/orchestration/worker/release/worker-release.test-fixture'
import { startFederatedWorker } from './federated-worker-start'

afterEach(() => vi.restoreAllMocks())

function stubLegacyServer(fixture: ReturnType<typeof createWorkerReleaseFixture>): void {
  vi.spyOn(
    fixture.runtime.parts.orchestration,
    'resolveOrchestrationWorkerServer'
  ).mockResolvedValue({
    environmentId: 'env_legacy',
    name: 'legacy-server',
    peerFingerprint: 'fp_legacy',
    homePeerFingerprint: 'fp_home',
    pairingRevision: 1
  })
  vi.spyOn(fixture.runtime.parts.orchestration, 'callOrchestrationWorkerServer').mockResolvedValue({
    runtimeId: 'runtime_legacy',
    capabilities: [
      ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
      ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY,
      ORCHESTRATION_WORKER_START_KIND_RUNTIME_CAPABILITY
    ]
  })
}

function startOnLegacy(
  fixture: ReturnType<typeof createWorkerReleaseFixture>,
  params: Record<string, unknown>,
  task?: Parameters<typeof startFederatedWorker>[0]['task']
) {
  return startFederatedWorker({
    params: WorkerStartParams.parse({
      from: 'term_coord',
      on: 'legacy-server',
      worktree: 'id:repo::worktree',
      agent: 'codex',
      ...params
    }),
    runtime: fixture.runtime,
    db: fixture.db,
    task,
    bindRunId: () => fixture.activeRunId,
    taskDeps: undefined,
    orchestrationMutation: {
      callerFingerprint: 'fp',
      requestId: 'req',
      method: 'orchestration.workerStart',
      payloadHash: 'hash'
    }
  })
}

it('refuses an explicit worker role when a capable server is routed through legacy federation', async () => {
  const fixture = createWorkerReleaseFixture()
  try {
    stubLegacyServer(fixture)
    await expect(
      startOnLegacy(fixture, { spec: 'Review the redirect fix', kind: 'reviewer' })
    ).rejects.toMatchObject({ code: 'capability_unsupported' })
    expect(fixture.db.db.prepare('SELECT COUNT(*) AS n FROM dispatch_contexts').get()).toEqual({
      n: 0
    })
    expect(fixture.db.db.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 0 })
  } finally {
    fixture.db.close()
  }
})

it('refuses a reviewer Task that enters the legacy path without an explicit role', async () => {
  const fixture = createWorkerReleaseFixture()
  try {
    stubLegacyServer(fixture)
    const task = fixture.db.tasks.createTask({
      runId: fixture.activeRunId,
      spec: 'Review the redirect fix',
      kind: 'reviewer'
    })
    await expect(
      startOnLegacy(fixture, { task: task.id }, fixture.db.tasks.getTask(task.id))
    ).rejects.toMatchObject({
      code: 'capability_unsupported',
      message:
        'Connected server legacy-server uses legacy federation, which cannot carry worker roles. This Task is already marked reviewer. Start locally or use a remote-owned server that supports worker roles. No effects were applied.'
    })
    expect(fixture.db.db.prepare('SELECT COUNT(*) AS n FROM dispatch_contexts').get()).toEqual({
      n: 0
    })
  } finally {
    fixture.db.close()
  }
})
