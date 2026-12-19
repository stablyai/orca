import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { getRemoteRunLink } from '../../../../../orchestration/db/remote-owned/remote-run-links'
import { callRemoteOwnedServer } from '../../../../../orchestration/federation/remote-owned/remote-owned-calls'
import { sealWorkerForMove } from './worker-session-seal'
import type { MoveSource } from './worker-move-plan'

const SEAL_TIMEOUT_MS = 180_000

export async function sealSource(
  runtime: OrcaRuntimeService,
  source: MoveSource,
  dispatchId: string,
  generation: number,
  force: boolean,
  basis: readonly string[] | null
): Promise<void> {
  if (source.conversationId === null) {
    await sealWorkerForMove(runtime, dispatchId, generation, force, basis)
    return
  }
  const link = getRemoteRunLink(runtime.getOrchestrationDb(), source.conversationId)
  if (!link) {
    throw new OrchestrationError(
      'remote_link_closed',
      "The worker's server link is closed. No effects were applied.",
      { effectsApplied: false }
    )
  }
  await callRemoteOwnedServer(runtime, link, {
    method: 'orchestration.sessionArchiveSeal',
    params: { dispatch: dispatchId, generation, force, ...(basis ? { basis } : {}) },
    timeoutMs: SEAL_TIMEOUT_MS,
    whileLink: ['open']
  })
}
