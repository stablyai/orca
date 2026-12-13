import { ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS } from '../../../../../shared/orchestration/orchestration-timing-budgets'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { getOrchestrationPeerCapabilityCache } from '../orchestration-peer-capability-cache'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationWorkerServer } from '../environment-transport'
import { ORCHESTRATION_WORKER_RESOURCES_RUNTIME_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { OrchestrationError } from '../../orchestration-error'
import { z } from 'zod'

export async function assertRemoteWorkerResourcesSupported(
  runtime: OrcaRuntimeService,
  server: OrchestrationWorkerServer,
  params: { skill?: string; account?: string; retryOf?: string }
): Promise<void> {
  if (!params.skill && !params.account && !params.retryOf) {
    return
  }
  if (await serverSupports(runtime, server, ORCHESTRATION_WORKER_RESOURCES_RUNTIME_CAPABILITY)) {
    return
  }
  if (!params.skill && !params.account && params.retryOf) {
    const prior = await runtime.callOrchestrationWorkerServer(
      server.environmentId,
      'orchestration.workerShow',
      { dispatch: params.retryOf },
      ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS,
      undefined,
      { expectedEnvironmentPairingRevision: server.pairingRevision }
    )
    const recorded = z
      .object({
        worker: z.object({
          startOptions: z.object({ skill: z.unknown().optional(), account: z.unknown().optional() })
        })
      })
      .safeParse(prior)
    if (
      recorded.success &&
      !recorded.data.worker.startOptions.skill &&
      !recorded.data.worker.startOptions.account
    ) {
      return
    }
  }
  throw new OrchestrationError(
    'capability_unsupported',
    `Connected server ${server.name} cannot honor worker --skill or --account, including selections from a retried worker. Update Orca on that host. No effects were applied.`,
    { effectsApplied: false }
  )
}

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
