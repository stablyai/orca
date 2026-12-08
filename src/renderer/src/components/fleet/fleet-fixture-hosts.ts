import type { FleetHost } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'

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
