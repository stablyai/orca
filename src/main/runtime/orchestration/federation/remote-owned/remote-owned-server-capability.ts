import { ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS } from '../../../../../shared/orchestration/orchestration-timing-budgets'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { getOrchestrationPeerCapabilityCache } from '../orchestration-peer-capability-cache'
import type { OrchestrationWorkerServer } from '../environment-transport'

/** Whether a paired server advertises `capability`, cached per pairing and runtime. */
export async function serverSupports(
  runtime: OrcaRuntimeService,
  server: OrchestrationWorkerServer,
  capability: string
): Promise<boolean> {
  const decision = await getOrchestrationPeerCapabilityCache(runtime).resolve({
    peerFingerprint: server.peerFingerprint,
    expectedRuntimeEpoch: null,
    capability,
    probe: () => readStatus(runtime, server)
  })
  return decision.supported
}

/** All of them, without what is remembered: the server may run another Orca since. */
export async function serverSupportsNow(
  runtime: OrcaRuntimeService,
  server: OrchestrationWorkerServer,
  capabilities: readonly string[]
): Promise<boolean> {
  const now = (await readStatus(runtime, server)).capabilities
  return capabilities.every((capability) => now?.includes(capability) === true)
}

const readStatus = (runtime: OrcaRuntimeService, server: OrchestrationWorkerServer) =>
  runtime.parts.orchestration.callOrchestrationWorkerServer(
    server.environmentId,
    'status.get',
    undefined,
    ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS,
    undefined,
    { expectedEnvironmentPairingRevision: server.pairingRevision }
  )
