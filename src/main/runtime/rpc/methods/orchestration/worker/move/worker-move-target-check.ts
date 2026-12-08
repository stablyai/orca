import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { OrchestrationWorkerServer } from '../../../../../orchestration/federation/environment-transport'
import { listRegisteredHosts } from '../../../../../orchestration/hosts/host-registry'
import { placementRefused } from '../../../../../orchestration/hosts/host-pool-placement'
import { fleetRoleRefusal } from '../../../../../../../shared/orchestration/hosts/host-fleet-role-contract'
import { archivedRepoSelector } from './session-archive-relay'
import { sourceHost, type MoveSource } from './worker-move-plan'

const PROJECT_PROBE_MS = 15_000

/**
 * Before a move stops its worker: the project the worker would start in exists on the target. A
 * move that failed there after the seal would leave the worker stopped and its Task hard to move.
 */
export async function requireTargetProject(
  runtime: OrcaRuntimeService,
  params: { dispatch: string; to: string; repo?: string },
  source: MoveSource,
  target: OrchestrationWorkerServer | null
): Promise<void> {
  const ref = { taskId: source.taskId, dispatchId: params.dispatch }
  const selector =
    params.repo ?? (await archivedRepoSelector(runtime, ref, sourceHost(runtime, source)))
  if (!selector) {
    return
  }
  const found = await (
    target
      ? runtime.callOrchestrationWorkerServer(
          target.environmentId,
          'repo.show',
          { repo: selector },
          PROJECT_PROBE_MS
        )
      : runtime.showRepo(selector)
  ).then(
    () => true,
    () => false
  )
  if (!found) {
    throw new OrchestrationError(
      'repo_not_found',
      `${params.to} has no project ${selector}; pass --repo with the project's selector there. No effects were applied.`,
      { effectsApplied: false }
    )
  }
}

/** A move lands only on a fleet worker: a remote host, or one leaving the fleet, takes none. */
export async function requireTargetIsWorker(
  runtime: OrcaRuntimeService,
  to: string,
  target: OrchestrationWorkerServer | null
): Promise<void> {
  if (!target) {
    return
  }
  const hosts = await listRegisteredHosts(runtime, { refresh: 'never', only: target.environmentId })
  const host = hosts.find((h) => h.environmentId === target.environmentId)
  const notHere = host ? fleetRoleRefusal(host) : null
  if (notHere) {
    throw placementRefused(`${to} ${notHere}.`)
  }
}

/** What a target must pass before any effect: a worker host, and for a move the Dispatch's project.
 *  A lost worker was never sealed here; its archive is checked when it restores. */
export async function requireMoveTarget(
  runtime: OrcaRuntimeService,
  params: { dispatch: string; to: string; repo?: string },
  source: MoveSource,
  target: OrchestrationWorkerServer | null,
  moving: boolean
): Promise<void> {
  await requireTargetIsWorker(runtime, params.to, target)
  if (moving) {
    await requireTargetProject(runtime, params, source, target)
  }
}
