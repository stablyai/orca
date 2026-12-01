import { ORCHESTRATION_SEND_INTERRUPT_RUNTIME_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS } from '../../../../../shared/orchestration/orchestration-timing-budgets'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcRequest } from '../../../rpc/core'
import type { RemoteRunLinkRow } from '../../db/remote-owned/remote-run-links'
import { OrchestrationError } from '../../orchestration-error'
import { getOrchestrationPeerCapabilityCache } from '../orchestration-peer-capability-cache'

/** Refuse `--interrupt` to a paired server whose runtime predates it, using the peer capability cache. */
export async function assertRemoteSupportsSendInterrupt(
  runtime: OrcaRuntimeService,
  request: Pick<RpcRequest, 'method'>,
  link: RemoteRunLinkRow,
  values: Record<string, unknown>
): Promise<void> {
  if (request.method !== 'orchestration.send' || values.interrupt !== true) {
    return
  }
  const server = await runtime.resolveOrchestrationWorkerServer(link.environment_id)
  const decision = await getOrchestrationPeerCapabilityCache(runtime).resolve({
    peerFingerprint: server.peerFingerprint,
    expectedRuntimeEpoch: null,
    capability: ORCHESTRATION_SEND_INTERRUPT_RUNTIME_CAPABILITY,
    probe: async () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: status.get returns RuntimeStatus; the cache reads only capabilities and runtimeId.
      (await runtime.callOrchestrationWorkerServer(
        server.environmentId,
        'status.get',
        undefined,
        ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS,
        undefined,
        { expectedEnvironmentPairingRevision: server.pairingRevision }
      )) as RuntimeStatus
  })
  if (!decision.supported) {
    throw new OrchestrationError(
      'unsupported_capability',
      `${server.name}'s Orca doesn't support orchestration send --interrupt yet. No effects were applied.`,
      { effectsApplied: false, server: server.name }
    )
  }
}
