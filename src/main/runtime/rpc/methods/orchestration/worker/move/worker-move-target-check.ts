import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { OrchestrationWorkerServer } from '../../../../../orchestration/federation/environment-transport'
import { listRegisteredHosts } from '../../../../../orchestration/hosts/host-registry'
import { placementRefused } from '../../../../../orchestration/hosts/host-pool-placement'
import {
  linkedCheckout,
  readHostRepoSelector
} from '../../../../../orchestration/db/hosts/host-repo-store'
import {
  PROJECT_PROBE_MS,
  projectNameSelector,
  resolveHostRepoSelector
} from '../../../../../orchestration/hosts/host-repo-selector'
import { fleetRoleRefusal } from '#shared/orchestration/hosts/host-fleet-role-contract'
import { archivedRepoSelector } from './session-archive-relay'
import { sourceHost, startRepoOf, type MoveSource } from './worker-move-plan'

export async function resolveMoveRepo(
  runtime: Pick<OrcaRuntimeService, 'showRepo'> & {
    parts: {
      orchestration: Pick<
        OrcaRuntimeService['parts']['orchestration'],
        'getOrchestrationDb' | 'callOrchestrationWorkerServer'
      >
    }
  },
  source: MoveSource,
  archived: string | null | undefined,
  sourceReachable: boolean
): Promise<string | undefined> {
  const selector = archived ?? startRepoOf(runtime, source) ?? undefined
  if (!selector || selector.startsWith('name:')) {
    return selector
  }
  if (source.environmentId === null) {
    const repo = await runtime.showRepo(selector).catch(() => null)
    return projectNameSelector(repo?.displayName) ?? selector
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const saved = readHostRepoSelector(db, source.environmentId, selector)
  if (saved) {
    return saved
  }
  const checkout = linkedCheckout(db, source.environmentId, selector)
  if (checkout) {
    const repo = await runtime.showRepo(`path:${checkout}`).catch(() => null)
    const portable = projectNameSelector(repo?.displayName)
    if (portable) {
      return portable
    }
  }
  return (
    (sourceReachable
      ? await resolveHostRepoSelector(runtime, source.environmentId, selector)
      : null) ?? selector
  )
}

/**
 * Before a move stops its worker: the project the worker would start in exists on the target. A
 * move that failed there after the seal would leave the worker stopped and its Task hard to move.
 */
export async function requireTargetProject(
  runtime: OrcaRuntimeService,
  to: string,
  selector: string | undefined,
  target: OrchestrationWorkerServer | null
): Promise<void> {
  if (!selector) {
    return
  }
  const found = await (
    target
      ? runtime.parts.orchestration.callOrchestrationWorkerServer(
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
      `${to} has no project ${selector}; pass --repo with the project's selector there. No effects were applied.`,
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

/** The OS the target reports, which must be able to check out every path a move carries; null when unknown. */
export async function moveTargetOs(
  runtime: OrcaRuntimeService,
  target: OrchestrationWorkerServer | null
): Promise<string | null> {
  if (!target) {
    return process.platform
  }
  const hosts = await listRegisteredHosts(runtime, {
    refresh: 'stale',
    only: target.environmentId
  }).catch(() => [])
  return hosts.find((h) => h.environmentId === target.environmentId)?.facts?.os ?? null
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
    const ref = { taskId: source.taskId, dispatchId: params.dispatch }
    const selector =
      params.repo ??
      (await resolveMoveRepo(
        runtime,
        source,
        await archivedRepoSelector(runtime, ref, sourceHost(runtime, source)),
        true
      ))
    await requireTargetProject(runtime, params.to, selector, target)
  }
}
