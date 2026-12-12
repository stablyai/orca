import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationWorkerServer } from '../../../../../orchestration/federation/environment-transport'
import { COORDINATOR_HOST_ID } from '../../../../../../../shared/orchestration/hosts/host-registry-contract'
import { placeOnNamedHost } from '../../../../../orchestration/hosts/host-named-placement'
import { startNeeds } from '../../../../../orchestration/hosts/host-start-needs'
import { refuseUntrustedHost } from '../../../../../orchestration/hosts/host-start-target'

/**
 * A move starts its worker on the target as `worker-start --on <target>` would: the host must be
 * trusted above none and have room (worker cap, budget, live free RAM and disk) for an agent run.
 * Checked before the worker is sealed, so a refusal leaves it running where it is. The hold keeps
 * the room until the start on the target settled.
 */
async function holdMoveTargetRoom(
  runtime: OrcaRuntimeService,
  target: OrchestrationWorkerServer | null
): Promise<() => void> {
  const { weight, needs } = startNeeds({})
  const { release } = await placeOnNamedHost(runtime, {
    environmentId: target?.environmentId ?? COORDINATOR_HOST_ID,
    name: target?.name ?? COORDINATOR_HOST_ID,
    weight,
    needs,
    key: undefined,
    waitMs: 0,
    projectKeys: []
  })
  return release
}

/** Runs a move on a trusted target, holding room there (not for `hold` false: a lost worker's resume). */
export async function withMoveTargetRoom<T>(
  runtime: OrcaRuntimeService,
  target: OrchestrationWorkerServer | null,
  hold: boolean,
  run: () => Promise<T>
): Promise<T> {
  if (target) {
    refuseUntrustedHost(runtime, target)
  }
  const release = hold ? await holdMoveTargetRoom(runtime, target) : null
  try {
    return await run()
  } finally {
    release?.()
  }
}
