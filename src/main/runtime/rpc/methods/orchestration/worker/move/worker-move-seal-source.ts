import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { getRemoteRunLink } from '../../../../../orchestration/db/remote-owned/remote-run-links'
import { callRemoteOwnedServer } from '../../../../../orchestration/federation/remote-owned/remote-owned-calls'
import { sealWorkerForMove, type SealOptions } from './worker-session-seal'
import type { MoveSource } from './worker-move-plan'

const SEAL_TIMEOUT_MS = 180_000

export async function sealSource(
  runtime: OrcaRuntimeService,
  source: MoveSource,
  dispatchId: string,
  generation: number,
  seal: SealOptions
): Promise<void> {
  if (source.conversationId === null) {
    await sealWorkerForMove(runtime, dispatchId, generation, seal)
    return
  }
  const link = getRemoteRunLink(
    runtime.parts.orchestration.getOrchestrationDb(),
    source.conversationId
  )
  if (!link) {
    throw new OrchestrationError(
      'remote_link_closed',
      "The worker's server link is closed. No effects were applied.",
      { effectsApplied: false }
    )
  }
  await callRemoteOwnedServer(runtime, link, {
    method: 'orchestration.sessionArchiveSeal',
    params: {
      dispatch: dispatchId,
      generation,
      force: seal.force,
      ...(seal.basis ? { basis: seal.basis } : {}),
      ...(seal.targetOs ? { targetOs: seal.targetOs } : {})
    },
    timeoutMs: SEAL_TIMEOUT_MS,
    whileLink: ['open']
  })
}
