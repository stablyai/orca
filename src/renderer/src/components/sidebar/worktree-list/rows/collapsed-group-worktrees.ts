import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { SidebarOccurrencePlan } from '#shared/sidebar-list/hosts/sidebar-row-host'
import type { LineageChildRef } from '#shared/sidebar-list/row-types'

const NO_WORKTREES: readonly LineageChildRef[] = []

/** The workspaces a project group's header hides when collapsed; in a host section, only that section's. */
export type CollapsedGroupWorktreeLookup = (
  groupKey: string,
  sectionHostId?: ExecutionHostId
) => readonly LineageChildRef[]

type GroupWorktrees = {
  all: LineageChildRef[]
  bySectionHost: Map<ExecutionHostId, LineageChildRef[]>
}

function indexGroupWorktrees({
  bySection,
  hostIdOf
}: SidebarOccurrencePlan): Map<string, GroupWorktrees> {
  const byGroupKey = new Map<string, GroupWorktrees>()
  for (const occurrences of bySection.values()) {
    for (const occurrence of occurrences) {
      // A nested workspace is drawn in its top ancestor's host section.
      let root = occurrence
      while (root.parent) {
        root = root.parent
      }
      const ref = { id: occurrence.row.id, hostId: hostIdOf(occurrence.row) }
      const sectionHostId = hostIdOf(root.row)
      for (let group = occurrence.sectionPath.parent; group; group = group.parent) {
        let worktrees = byGroupKey.get(group.key)
        if (!worktrees) {
          worktrees = { all: [], bySectionHost: new Map() }
          byGroupKey.set(group.key, worktrees)
        }
        worktrees.all.push(ref)
        const onHost = worktrees.bySectionHost.get(sectionHostId)
        if (onHost) {
          onHost.push(ref)
        } else {
          worktrees.bySectionHost.set(sectionHostId, [ref])
        }
      }
    }
  }
  return byGroupKey
}

/** Indexes the plan on first use, so a sidebar with no collapsed group does no work. */
export function createCollapsedGroupWorktreeLookup(
  plan: SidebarOccurrencePlan
): CollapsedGroupWorktreeLookup {
  let byGroupKey: Map<string, GroupWorktrees> | undefined
  return (groupKey, sectionHostId) => {
    byGroupKey ??= indexGroupWorktrees(plan)
    const worktrees = byGroupKey.get(groupKey)
    return (
      (sectionHostId ? worktrees?.bySectionHost.get(sectionHostId) : worktrees?.all) ?? NO_WORKTREES
    )
  }
}
