import type { HostSectionRow } from '#shared/sidebar-list/hosts/host-section-rows'
import type { SidebarOccurrencePlan } from '#shared/sidebar-list/hosts/sidebar-row-host'
import type { GroupHeaderRow, HiddenWorktreesNoticeRow } from '#shared/sidebar-list/row-types'
import { isProjectSectionGroupKey } from '#shared/sidebar-list/sections/group-keys'

function hasSingleWorktree(collapseKey: string, { bySection }: SidebarOccurrencePlan): boolean {
  return isProjectSectionGroupKey(collapseKey) && bySection.get(collapseKey)?.length === 1
}

/** Fold state for Compact tree: a project with one workspace has no chevron, so it is never folded. */
export function withoutSingleWorktreeProjects(
  collapsedGroups: Set<string>,
  occurrencePlan: SidebarOccurrencePlan
): Set<string> {
  const single = [...collapsedGroups].filter((key) => hasSingleWorktree(key, occurrencePlan))
  if (single.length === 0) {
    return collapsedGroups
  }
  const next = new Set(collapsedGroups)
  single.forEach((key) => next.delete(key))
  return next
}

/** Marks the project headers whose fold state `withoutSingleWorktreeProjects` ignores. */
export function markUnfoldableProjects(
  rows: readonly HostSectionRow[],
  occurrencePlan: SidebarOccurrencePlan
): HostSectionRow[] {
  return rows.map((row) =>
    row.type === 'header' && hasSingleWorktree(row.collapseKey ?? row.key, occurrencePlan)
      ? { ...row, unfoldable: true }
      : row
  )
}

function endsProjectSection(row: HostSectionRow): boolean {
  return row.type === 'header' || row.type === 'host-header' || row.type === 'project-window-marker'
}

/**
 * Compact tree's rows under project grouping: a project whose only row is one workspace becomes that
 * workspace's row, and a project's hidden-worktree lines become a count on its row. A merged header stays in the list
 * at no height, since ordering, dragging and reveal find projects by their header.
 */
export function toCompactTreeRows(rows: readonly HostSectionRow[]): HostSectionRow[] {
  const result: HostSectionRow[] = []
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]
    if (row.type !== 'header' || row.icon.kind !== 'project') {
      result.push(row)
      continue
    }
    const hiddenWorktreeNotices: HiddenWorktreesNoticeRow[] = []
    const section: HostSectionRow[] = []
    while (index + 1 < rows.length && !endsProjectSection(rows[index + 1])) {
      index += 1
      const line = rows[index]
      if (
        line.type === 'new-external-worktrees-inbox' ||
        (line.type === 'imported-worktrees-card' && line.placement === 'repo-group')
      ) {
        hiddenWorktreeNotices.push(line)
      } else {
        section.push(line)
      }
    }
    const only = section.length === 1 && row.repo && row.count === 1 ? section[0] : undefined
    if (only?.type === 'item' && only.depth === 0 && only.lineageChildCount === 0) {
      const header: GroupHeaderRow = { ...row, treeRow: 'merged', hiddenWorktreeNotices }
      result.push(header, { ...only, mergedProject: header })
    } else {
      result.push({ ...row, treeRow: 'group', hiddenWorktreeNotices }, ...section)
    }
  }
  return result
}
