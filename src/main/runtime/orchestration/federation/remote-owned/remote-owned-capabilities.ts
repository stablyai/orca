import { ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS } from '../../../../../shared/orchestration/orchestration-timing-budgets'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeCapability } from '#shared/remote-runtime/protocol/protocol-version'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { getOrchestrationPeerCapabilityCache } from '../orchestration-peer-capability-cache'
import type { OrchestrationWorkerServer } from '../environment-transport'

export async function serverSupports(
  runtime: OrcaRuntimeService,
  server: OrchestrationWorkerServer,
  capability: string
): Promise<boolean> {
  const decision = await getOrchestrationPeerCapabilityCache(runtime).resolve({
    peerFingerprint: server.peerFingerprint,
    expectedRuntimeEpoch: null,
    capability,
    probe: () => readServerStatus(runtime, server)
  })
  return decision.supported
}

/** Asks the server itself: a cached yes outlives a downgrade. */
export async function serverSupportsNow(
  runtime: OrcaRuntimeService,
  server: OrchestrationWorkerServer,
  capability: RuntimeCapability
): Promise<boolean> {
  const status = await readServerStatus(runtime, server)
  return status.capabilities?.includes(capability) === true
}

async function readServerStatus(
  runtime: OrcaRuntimeService,
  server: OrchestrationWorkerServer
): Promise<RuntimeStatus> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: status.get answers RuntimeStatus; only its capabilities and runtime ID are read.
  return (await runtime.parts.orchestration.callOrchestrationWorkerServer(
    server.environmentId,
    'status.get',
    undefined,
    ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS,
    undefined,
    { expectedEnvironmentPairingRevision: server.pairingRevision }
  )) as RuntimeStatus
}
