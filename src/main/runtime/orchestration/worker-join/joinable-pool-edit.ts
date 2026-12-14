import type { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationError } from '../orchestration-error'
import { refuseWhenWorkerFleetOff } from '../federation/worker-fleet-switch'
import { createJoinablePool } from '../db/hosts/joinable-pool-store'
import { setHostMaxWorkers } from '../db/hosts/host-registry-store'
import { activePoolMembers } from './joined-worker-store'
import type {
  JoinablePool,
  JoinablePoolDetails,
  JoinablePoolInput,
  JoinablePoolInstallCommand
} from '../../../../shared/orchestration/worker-join/worker-join-contract'
import { poolMode } from '../../../../shared/orchestration/worker-join/pool-on-demand-settings'
import { resolveCoordinatorJoinEndpoint } from './coordinator-join-endpoint'
import { poolChartDrift, renderPoolUpgradeCommand } from './pool-upgrade-command'
import { poolManagerStatus } from './pool-manager/on-demand-pool-controller'
import {
  NO_EFFECTS,
  normalizedInput,
  poolDetails,
  poolOrThrow,
  refuseNonOwner,
  workerChartOf,
  type OwnerContext
} from './joinable-pool-admin'

/**
 * Saves every setting of a pool. What its manager reads (min idle, max pods, sizes, idle timeout,
 * totals, trust, labels) applies on its next sync; chart values show as "Needs helm upgrade" until
 * the manager reports running with them. Its name, namespace and mode stay.
 */
export async function updateJoinablePoolAsOwner(
  runtime: OrcaRuntimeService,
  input: JoinablePoolInput,
  ctx: OwnerContext
): Promise<JoinablePoolDetails> {
  refuseWhenWorkerFleetOff(runtime, 'Joinable pools')
  refuseNonOwner(ctx)
  const current = poolOrThrow(runtime, input.name)
  if (input.namespace !== current.namespace || poolMode(input) !== poolMode(current)) {
    throw new OrchestrationError(
      'invalid_argument',
      `A pool keeps its namespace and mode; make a new pool for another. No effects were applied.`,
      NO_EFFECTS
    )
  }
  const coordinator = await resolveCoordinatorJoinEndpoint(runtime)
  const db = runtime.getOrchestrationDb()
  const pool = createJoinablePool(db, normalizedInput(mergedPoolEdit(current, input)))
  if (poolMode(pool) === 'fixed' && current.memberMaxWorkers !== pool.memberMaxWorkers) {
    // Its members take the new limit now; on-demand pods follow it on the manager's next sync.
    for (const member of activePoolMembers(db, pool.name)) {
      setHostMaxWorkers(db, member.environmentId, pool.memberMaxWorkers)
    }
  }
  return poolDetails(runtime, pool, coordinator)
}

const carried = <T extends object>(stored: T, edit: T): T => ({
  ...stored,
  ...Object.fromEntries(Object.entries(edit).filter(([, value]) => value !== undefined))
})

/** The edit over the stored pool: fields it does not carry (an older client) keep their value; null clears. */
export function mergedPoolEdit(current: JoinablePool, input: JoinablePoolInput): JoinablePoolInput {
  // What the manager reported is the store's own, read fresh when it writes.
  const { createdAt: _createdAt, runningImage: _image, podSizes: _sizes, ...stored } = current
  const merged = carried<JoinablePoolInput>(stored, input)
  return stored.onDemand && input.onDemand
    ? { ...merged, onDemand: carried(stored.onDemand, input.onDemand) }
    : merged
}

/** `helm upgrade --reuse-values` with the chart values that changed (all of them before the
 *  manager reported), at the coordinator's chart version. Nothing is minted. */
export async function joinablePoolUpgradeCommandAsOwner(
  runtime: OrcaRuntimeService,
  name: string,
  ctx: OwnerContext
): Promise<JoinablePoolInstallCommand> {
  refuseWhenWorkerFleetOff(runtime, 'Joinable pools')
  refuseNonOwner(ctx)
  const pool = poolOrThrow(runtime, name)
  const chart = workerChartOf(runtime)
  if (!chart) {
    throw new OrchestrationError(
      'unsupported',
      'This coordinator knows no worker chart: set one with `orca orchestration worker-chart-set`. No effects were applied.',
      NO_EFFECTS
    )
  }
  const running = poolManagerStatus(pool.name)?.chart ?? null
  const paths = running
    ? poolChartDrift(pool, running)
    : [
        'image.repository',
        'image.digest',
        'persistence.enabled',
        'persistence.storageClass',
        'persistence.onRetire'
      ]
  return { command: renderPoolUpgradeCommand(pool, chart, paths) }
}
