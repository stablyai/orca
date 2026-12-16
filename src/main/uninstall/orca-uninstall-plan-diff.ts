import { collapseHomePath } from '../../shared/skills/bundled/bundled-skill-locations'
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

/** A partial removal can leave a subset for retry. Additions need new approval. */
export function approvedAgentHookPaths(
  agents: OrcaUninstallPlan['agents'],
  homeDir: string,
  changed = new Set<string>()
) {
  const approved = new Map(
    agents.map(({ agent, paths }) => [agent, new Set(paths.map((entry) => entry.path))])
  )
  return (agent: string, paths: readonly string[]): void => {
    const allowed = approved.get(agent)
    if (!allowed || paths.some((path) => !allowed.has(collapseHomePath(path, homeDir)))) {
      changed.add(agent)
      throw new Error(
        'Agent hook files changed since confirmation. Review the uninstall plan again.'
      )
    }
  }
}
