import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext } from '../../../rpc/core'
import { ORCHESTRATION_WORKER_RELEASE_ON_DONE_RUNTIME_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { WorkerStartParams } from '../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { startWorker } from '../../../rpc/methods/orchestration/worker/worker-start-method'
import { serverStartOptions } from './remote-owned-start'
import { refuseUnsupportedReleaseOnDone } from './remote-server-capability'

type Runtime = Parameters<typeof refuseUnsupportedReleaseOnDone>[0]

const server = {
  environmentId: 'env-x8',
  name: 'x8',
  peerFingerprint: 'peer-x8',
  homePeerFingerprint: null,
  pairingRevision: 1
}

function runtimeWith(serverCapabilities: string[]): Runtime {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the capability probe reads only this member.
  return {
    callOrchestrationWorkerServer: async () => ({
      runtimeId: `x8-runtime-${serverCapabilities.length}`,
      capabilities: serverCapabilities
    })
  } as unknown as Runtime
}

describe('worker-start --release-on-done --on <server>', () => {
  let db: OrchestrationDb
  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
  })
  afterEach(() => db.close())

  it('carries the choice to a server that owns its workers', async () => {
    const params = WorkerStartParams.parse({
      spec: 'work',
      from: 'term_coord',
      on: 'x8',
      worktree: 'new-top-level',
      releaseOnDone: true
    })
    expect(serverStartOptions(params)).toMatchObject({ releaseOnDone: true })
    await expect(
      refuseUnsupportedReleaseOnDone(
        runtimeWith([ORCHESTRATION_WORKER_RELEASE_ON_DONE_RUNTIME_CAPABILITY]),
        params,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the probe reads only the name and fingerprint.
        { ...server, peerFingerprint: 'peer-new' } as never
      )
    ).resolves.toBeUndefined()
  })

  it('refuses before any effect when the server would drop the choice', async () => {
    await expect(
      refuseUnsupportedReleaseOnDone(
        runtimeWith([]),
        { releaseOnDone: true },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the probe reads only the name and fingerprint.
        { ...server, peerFingerprint: 'peer-old' } as never
      )
    ).rejects.toMatchObject({ code: 'incompatible_runtime', data: { effectsApplied: false } })
  })

  it('is refused on the older path, where the server does not own its workers', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refusal comes before the runtime is read.
    const ctx = { runtime: { getOrchestrationDb: () => db } } as unknown as RpcContext & {
      runtime: OrcaRuntimeService
    }
    const params = WorkerStartParams.parse({
      spec: 'work',
      from: 'term_coord',
      on: 'x8',
      releaseOnDone: true
    })
    await expect(startWorker(params, ctx)).rejects.toMatchObject({
      code: 'incompatible_runtime',
      message: expect.stringContaining('--release-on-done')
    })
  })
})
