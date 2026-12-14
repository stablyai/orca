import type { FleetHost } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import type {
  FleetHistory,
  FleetHistoryWork
} from '../../../../shared/orchestration/fleet-dashboard/fleet-history-contract'

export const FIXTURE_AT = '2026-01-01T00:00:00.000Z'

/** A made-up fleet host for fixtures: 8 CPUs, 32 GiB, live. */
export function fixtureFleetHost(
  environmentId: string,
  name: string,
  load: number,
  extra: Partial<FleetHost> = {}
): FleetHost {
  return {
    environmentId,
    name,
    hostClass: 'server',
    accepts: ['light', 'heavy'],
    trust: 'none',
    labels: {},
    maxWorkers: 4,
    facts: {
      os: 'linux',
      appVersion: '1.0.0',
      machineName: name,
      installationId: null,
      agents: null,
      resources: {
        ramTotalMib: 32_768,
        ramAvailableMib: 18_432,
        cpuCount: 8,
        load1: 2.4,
        diskFreeMib: 210_000,
        pnpmStore: true
      },
      observedAt: FIXTURE_AT
    },
    leaseState: 'live',
    load,
    identityChangedAt: null,
    lease: null,
    workers: [],
    jobs: [],
    drain: null,
    ...extra
  }
}

const HOUR_MS = 3_600_000

/** Made-up finished work over the day before FIXTURE_AT: a job every few hours per place, each
 *  `failEvery`th one failed. */
export function fixtureFleetHistory(
  places: readonly { environmentId: string; name: string | null; pool?: string }[]
): FleetHistory {
  const end = Date.parse(FIXTURE_AT)
  const work: FleetHistoryWork[] = places.flatMap((place, p) =>
    Array.from({ length: 6 + p }, (_, j) => {
      const endedAt = end - ((j * (3 + p) + p) % 23) * HOUR_MS - 5 * 60_000
      const minutes = 15 + ((j * 17 + p * 11) % 70)
      return {
        dispatchId: `${place.environmentId}-${j}`,
        taskId: null,
        title: null,
        agent: 'claude',
        place: { environmentId: place.environmentId, name: place.name, pool: place.pool ?? null },
        startedAt: new Date(endedAt - minutes * 60_000).toISOString(),
        endedAt: new Date(endedAt).toISOString(),
        outcome: (j + p) % 5 === 3 ? ('failed' as const) : ('done' as const),
        openable: false
      }
    })
  )
  return {
    at: FIXTURE_AT,
    since: new Date(end - 24 * HOUR_MS).toISOString(),
    work,
    pods: [],
    truncated: false
  }
}
