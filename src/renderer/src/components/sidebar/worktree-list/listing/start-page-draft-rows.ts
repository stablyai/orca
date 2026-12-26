import type { StartPageState } from '@/store/slices/ui/start-page-state'
import {
  getRepoExecutionHostIdOrDefault,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import type {
  GroupHeaderRow,
  PendingCreationRow,
  WorktreeGroupBy
} from '../../../../../../shared/sidebar-list/row-types'
import { NO_PROJECT_GROUP_KEY } from './no-project-rows'

/** A draft is a creation that has not begun, so dragging, folding and reveal treat it as one. */
export type StartPageDraftRow = PendingCreationRow & {
  page: StartPageState
  /** Depth of the heading it sits under. */
  groupDepth: number
}

export function isStartPageDraftRow(row: PendingCreationRow): row is StartPageDraftRow {
  return 'page' in row
}

export function isProjectlessDraft({ draft }: StartPageState): boolean {
  return draft.repoId === null && draft.projectGroupId === null
}

export function getPendingCreationRowHeight(row: PendingCreationRow): number {
  return isStartPageDraftRow(row) ? 28 : 56
}

type DraftPlacement = {
  groupBy: WorktreeGroupBy
  collapsedGroups: ReadonlySet<string>
  repoIdsBySection: ReadonlyMap<string, ReadonlySet<string>>
  repoMap: ReadonlyMap<string, Repo>
  projectGroups: readonly ProjectGroup[]
  defaultHostId: ExecutionHostId
}

/** Lists each draft under its project, project group or "No project", else at the very top; the same array without drafts. */
export function withStartPageDraftRows(
  rows: HostSectionRow[],
  drafts: readonly StartPageState[],
  placement: DraftPlacement
): HostSectionRow[] {
  if (drafts.length === 0) {
    return rows
  }
  const top: StartPageDraftRow[] = []
  const byHeader = new Map<GroupHeaderRow, StartPageDraftRow[]>()
  for (const page of drafts) {
    const header = findDraftHeader(rows, page, placement)
    if (header === 'folded') {
      continue
    }
    const row: StartPageDraftRow = {
      type: 'pending-creation',
      key: `pending:start-page-${page.id}`,
      creationId: `start-page-${page.id}`,
      repo: undefined,
      page,
      groupDepth: header?.projectGroupDepth ?? 0
    }
    const siblings = header ? (byHeader.get(header) ?? []) : top
    siblings.push(row)
    if (header) {
      byHeader.set(header, siblings)
    }
  }
  return [
    ...top,
    ...rows.flatMap((row): HostSectionRow[] => {
      const listed = row.type === 'header' ? byHeader.get(row) : undefined
      return listed ? [row, ...listed] : [row]
    })
  ]
}

function findDraftHeader(
  rows: readonly HostSectionRow[],
  page: StartPageState,
  placement: DraftPlacement
): GroupHeaderRow | 'folded' | null {
  const { repoId, projectGroupId } = page.draft
  const { collapsedGroups, repoIdsBySection, repoMap, projectGroups, defaultHostId } = placement
  const unlessFolded = (header: GroupHeaderRow) =>
    collapsedGroups.has(header.collapseKey ?? header.key) ? 'folded' : header
  const headers = rows.filter((row) => row.type === 'header')
  if (isProjectlessDraft(page)) {
    const own = headers.find((row) => row.key === NO_PROJECT_GROUP_KEY)
    return own ? unlessFolded(own) : null
  }
  if (placement.groupBy !== 'repo') {
    return null
  }
  const repo = projectGroupId === null && repoId !== null ? repoMap.get(repoId) : undefined
  if (repo) {
    const own = headers.find(
      (row) =>
        row.repo !== undefined &&
        (row.repo.id === repo.id || repoIdsBySection.get(row.key)?.has(repo.id) === true)
    )
    if (own) {
      return unlessFolded(own)
    }
    const host = getRepoExecutionHostIdOrDefault(repo, defaultHostId)
    if (rows.some((row) => row.type === 'host-header' && row.collapsed && row.hostId === host)) {
      return 'folded'
    }
  }
  const seen = new Set<string>()
  for (
    let groupId = projectGroupId ?? repo?.projectGroupId;
    groupId && !seen.has(groupId);
    groupId = projectGroups.find((group) => group.id === groupId)?.parentGroupId
  ) {
    seen.add(groupId)
    const own = headers.find((row) => !row.repo && row.projectGroup?.id === groupId)
    if (own) {
      return unlessFolded(own)
    }
  }
  return null
}
