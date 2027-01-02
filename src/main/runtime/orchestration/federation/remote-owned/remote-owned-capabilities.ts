import { ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS } from '../../../../../shared/orchestration/orchestration-timing-budgets'
import { getOrchestrationPeerCapabilityCache } from '../orchestration-peer-capability-cache'
import type { OrchestrationWorkerServer } from '../environment-transport'
import type { RemoteOwnedRuntime } from './remote-owned-calls'

export async function serverSupports(
  runtime: RemoteOwnedRuntime,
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
  runtime: RemoteOwnedRuntime,
  server: OrchestrationWorkerServer,
  capabilities: readonly string[]
): Promise<boolean> {
  const now = (await readStatus(runtime, server)).capabilities
  return capabilities.every((capability) => now?.includes(capability) === true)
}

const readStatus = (runtime: RemoteOwnedRuntime, server: OrchestrationWorkerServer) =>
  runtime.parts.orchestration.callOrchestrationWorkerServer(
    server.environmentId,
    'status.get',
    undefined,
    ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS,
    undefined,
    { expectedEnvironmentPairingRevision: server.pairingRevision }
  )
