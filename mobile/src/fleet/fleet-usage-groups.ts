import type {
  SessionMemory,
  WorktreeMemory
} from '../../../src/shared/diagnostics/process-stats-types'
import {
  sortResourceRows,
  type ResourceSortOption
} from '../../../src/shared/diagnostics/resource-row-order'

/** A terminal with its place in the host's list, so "Terminal 2" names the same one in every sort. */
export type FleetUsageTerminal = SessionMemory & { number: number }

export type FleetUsageWorktree = Omit<WorktreeMemory, 'sessions'> & {
  sessions: FleetUsageTerminal[]
}

/** A project's workspaces with their summed usage, as the desktop's resource popover groups them. */
export type FleetUsageGroup = {
  repoId: string
  repoName: string
  cpu: number
  memory: number
  worktrees: FleetUsageWorktree[]
}

/** Projects, their workspaces and each workspace's terminals in one sort order. */
export function groupFleetUsage(
  worktrees: readonly WorktreeMemory[],
  sort: ResourceSortOption
): FleetUsageGroup[] {
  const byRepo = new Map<string, WorktreeMemory[]>()
  for (const wt of worktrees) {
    byRepo.set(wt.repoId, [...(byRepo.get(wt.repoId) ?? []), wt])
  }
  const groups = [...byRepo.values()].map((list) => ({
    repoId: list[0].repoId,
    repoName: list[0].repoName,
    cpu: list.reduce((sum, wt) => sum + wt.cpu, 0),
    memory: list.reduce((sum, wt) => sum + wt.memory, 0),
    worktrees: sortResourceRows(list, sort, (wt) => ({
      cpu: wt.cpu,
      memory: wt.memory,
      name: wt.worktreeName,
      id: wt.worktreeId
    })).map((wt) => ({
      ...wt,
      sessions: sortResourceRows(
        wt.sessions.map((session, index) => ({ ...session, number: index + 1 })),
        sort,
        (s) => ({
          cpu: s.cpu,
          memory: s.memory,
          // Terminals are named by number, so by name keeps the host's order.
          name: String(s.number).padStart(6, '0'),
          id: s.sessionId
        })
      )
    }))
  }))
  return sortResourceRows(groups, sort, (group) => ({
    cpu: group.cpu,
    memory: group.memory,
    name: group.repoName,
    id: group.repoId
  }))
}

/** The largest value in `values`, so bars read against the host's heaviest row. */
export function largest(values: readonly number[]): number {
  return values.reduce((max, value) => Math.max(max, value), 0)
}

/** A host's summed usage over its workspaces. */
export function fleetUsageTotal(worktrees: readonly WorktreeMemory[]): {
  cpu: number
  memory: number
} {
  return worktrees.reduce(
    (sum, wt) => ({ cpu: sum.cpu + wt.cpu, memory: sum.memory + wt.memory }),
    { cpu: 0, memory: 0 }
  )
}
