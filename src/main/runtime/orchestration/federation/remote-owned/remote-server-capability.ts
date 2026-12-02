import { ORCHESTRATION_WORKER_RELEASE_ON_DONE_RUNTIME_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS } from '../../../../../shared/orchestration/orchestration-timing-budgets'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { WorkerStartInput } from '../../../rpc/methods/orchestration/worker/start/worker-start-input'
import { OrchestrationError } from '../../orchestration-error'
import { getOrchestrationPeerCapabilityCache } from '../orchestration-peer-capability-cache'
import type { OrchestrationWorkerServer } from '../environment-transport'

/** Whether a paired server advertises `capability`, probed once per server runtime. */
export async function serverSupports(
  runtime: OrcaRuntimeService,
  server: OrchestrationWorkerServer,
  capability: string
): Promise<boolean> {
  const decision = await getOrchestrationPeerCapabilityCache(runtime).resolve({
    peerFingerprint: server.peerFingerprint,
    expectedRuntimeEpoch: null,
    capability,
    probe: async () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: status.get answers RuntimeStatus; the cache reads only its capabilities and runtime ID.
      (await runtime.callOrchestrationWorkerServer(
        server.environmentId,
        'status.get',
        undefined,
        ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS,
        undefined,
        { expectedEnvironmentPairingRevision: server.pairingRevision }
      )) as RuntimeStatus
  })
  return decision.supported
}

/** Before anything is written: an older server would drop --release-on-done and keep the worker open. */
export async function refuseUnsupportedReleaseOnDone(
  runtime: OrcaRuntimeService,
  params: Pick<WorkerStartInput, 'releaseOnDone'>,
  server: OrchestrationWorkerServer
): Promise<void> {
  if (
    params.releaseOnDone &&
    !(await serverSupports(
      runtime,
      server,
      ORCHESTRATION_WORKER_RELEASE_ON_DONE_RUNTIME_CAPABILITY
    ))
  ) {
    throw new OrchestrationError(
      'incompatible_runtime',
      `${server.name} does not support --release-on-done; update Orca there, or start without it and release the worker after it reports. No effects were applied.`,
      { effectsApplied: false }
    )
  }
}
