import { isDeepStrictEqual } from 'node:util'
import type { OrcaUninstallPlan } from '../../shared/uninstall/orca-uninstall-types'

function targets(plan: OrcaUninstallPlan) {
  return {
    ...plan,
    planId: undefined,
    agents: plan.agents
      .map((entry) => ({
        ...entry,
        paths: entry.paths.toSorted((a, b) => a.path.localeCompare(b.path))
      }))
      .sort((a, b) => a.agent.localeCompare(b.agent)),
    hosts: plan.hosts.toSorted((a, b) => a.hostId.localeCompare(b.hostId))
  }
}

export function hasChangedUninstallDestructiveTargets(
  approved: OrcaUninstallPlan,
  latest: OrcaUninstallPlan
): boolean {
  return !isDeepStrictEqual(targets(approved), targets(latest))
}
