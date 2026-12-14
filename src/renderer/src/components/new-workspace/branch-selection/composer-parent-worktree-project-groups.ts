import type { Repo } from '../../../../../shared/repository/repo-types'
import type { ProjectOrderBy } from '../../../../../shared/ui-chrome/ui-chrome-types'
import {
  buildProjectSections,
  getProjectGroupingForRepo,
  type ProjectGroupingIndex
} from '../../../../../shared/sidebar-list/sections/project-section-grouping'
import { withRepoSectionDisplayLabels } from '../../../../../shared/sidebar-list/sections/project-section-order'
import { compareWorktreeDisplayName } from '../../../../../shared/worktree/display-name-order'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../shared/worktree/types'

/** A null label marks candidates whose repo left the catalog, shown under "Other". */
export type ParentCandidateGroup = { key: string; label: string | null; candidates: Worktree[] }

export type ParentPickerRow =
  | { kind: 'none' }
  | { kind: 'project'; group: ParentCandidateGroup }
  | { kind: 'candidate'; candidate: Worktree }

/** Stable virtual-row key; candidates are host-qualified because ids can repeat across machines. */
export function parentPickerRowKey(row: ParentPickerRow): string {
  if (row.kind === 'none') {
    return 'no-parent'
  }
  return row.kind === 'project'
    ? `project:${row.group.key}`
    : getWorktreeHostIdentity(row.candidate)
}

const OTHER_GROUP_KEY = 'other'

type GroupArgs = {
  repoMap: ReadonlyMap<string, Repo>
  projectIndex: ProjectGroupingIndex | null
  repoOrder: ReadonlyMap<string, number>
  projectOrderBy: ProjectOrderBy
  selectedRepoId: string
  isCrossStoreCandidate: (candidate: Worktree) => boolean
}

/** Same sections, labels and order as the sidebar, so same-named workspaces read as they do there; the new workspace's project leads. */
export function groupParentCandidatesByProject(
  candidates: readonly Worktree[],
  {
    repoMap,
    projectIndex,
    repoOrder,
    projectOrderBy,
    selectedRepoId,
    isCrossStoreCandidate
  }: GroupArgs
): ParentCandidateGroup[] {
  const sections = withRepoSectionDisplayLabels(
    buildProjectSections({
      items: candidates,
      repoIdOf: (candidate) => candidate.repoId,
      repoMap,
      projectIndex,
      placeholderRepoIds: [],
      repoOrder,
      projectOrderBy
    })
  )
  const selectedKey = getProjectGroupingForRepo(selectedRepoId, repoMap, projectIndex).key
  const known: ParentCandidateGroup[] = []
  const other: Worktree[] = []
  for (const [key, section] of sections) {
    if (section.repo) {
      const group = { key, label: section.label, candidates: section.items }
      if (key === selectedKey) {
        known.unshift(group)
      } else {
        known.push(group)
      }
    } else {
      other.push(...section.items)
    }
  }
  if (other.length > 0) {
    known.push({ key: OTHER_GROUP_KEY, label: null, candidates: other })
  }
  return known.map((group) => ({
    ...group,
    candidates: sortWithinProject(group.candidates, isCrossStoreCandidate)
  }))
}

// Parents on the new workspace's own machine are the common pick.
function sortWithinProject(
  candidates: readonly Worktree[],
  isCrossStoreCandidate: (candidate: Worktree) => boolean
): Worktree[] {
  return candidates
    .map((candidate) => ({ candidate, crossStore: isCrossStoreCandidate(candidate) }))
    .sort(
      (a, b) =>
        Number(a.crossStore) - Number(b.crossStore) ||
        compareWorktreeDisplayName(a.candidate, b.candidate)
    )
    .map(({ candidate }) => candidate)
}

/** Search results stay flat and ranked; headings only help when the list spans projects. */
export function buildParentPickerRows(
  groups: readonly ParentCandidateGroup[],
  searchResults: readonly Worktree[] | null
): ParentPickerRow[] {
  const rows: ParentPickerRow[] = [{ kind: 'none' }]
  if (searchResults) {
    for (const candidate of searchResults) {
      rows.push({ kind: 'candidate', candidate })
    }
    return rows
  }
  for (const group of groups) {
    if (groups.length > 1) {
      rows.push({ kind: 'project', group })
    }
    for (const candidate of group.candidates) {
      rows.push({ kind: 'candidate', candidate })
    }
  }
  return rows
}

/** Next selectable row in `direction`, skipping headings; stays put at either end. */
export function stepParentPickerRow(
  rows: readonly ParentPickerRow[],
  from: number,
  direction: 1 | -1
): number {
  let index = from + direction
  while (rows[index]?.kind === 'project') {
    index += direction
  }
  return rows[index] ? index : from
}
