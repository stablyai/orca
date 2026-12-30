import {
  canonicalExecutionHostId,
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../src/shared/execution-host/execution-host'
import { getProjectIdentityKey } from '../../../../../src/shared/project/host-setup/project-host-setup-projection'
import { compareRecentRank } from '../../../../../src/shared/sidebar-list/sections/project-section-order'
import type { LauncherListSection } from '../../launcher/LauncherListPicker'
import { getCheckoutOptionId, type getNewWorkspaceRunTarget } from './new-workspace-project-targets'

/** Below this count a project list is scannable without section headers; matches desktop ProjectCombobox. */
export const PROJECT_PICKER_SECTION_THRESHOLD = 6
export const PROJECT_PICKER_RECENT_LIMIT = 3

type WorkspaceRepo = Parameters<typeof getNewWorkspaceRunTarget>[0]

export type NewWorkspaceProjectActivity = {
  repoId: string
  hostId?: string
  lastActivityAt?: number
  isArchived?: boolean
}

// A repo id names one repo per host, so a row counts only for the repo on the host that listed it.
function isActivityOfRepo(row: NewWorkspaceProjectActivity, repo: WorkspaceRepo): boolean {
  if (row.repoId !== repo.id) {
    return false
  }
  const repoHostId = getRepoExecutionHostId(repo)
  if (row.hostId) {
    return canonicalExecutionHostId(row.hostId) === canonicalExecutionHostId(repoHostId)
  }
  // Desktop catalog rows omit hostId; relayed server rows always carry one.
  return parseExecutionHostId(repoHostId)?.kind !== 'runtime'
}

/** Project IDs with active workspace activity ordered newest-first, matching sidebar Recent order. */
export function getRecentNewWorkspaceProjectIds<
  TOption extends { id: string },
  TRepo extends WorkspaceRepo
>(
  options: readonly TOption[],
  repos: readonly TRepo[],
  worktrees: readonly NewWorkspaceProjectActivity[]
): string[] {
  const rowsByRepoId = new Map<string, NewWorkspaceProjectActivity[]>()
  for (const row of worktrees) {
    if (!row.isArchived && (row.lastActivityAt ?? 0) > 0) {
      const rows = rowsByRepoId.get(row.repoId)
      if (rows) {
        rows.push(row)
      } else {
        rowsByRepoId.set(row.repoId, [row])
      }
    }
  }
  const optionIds = new Set(options.map((option) => option.id))
  const latestByOptionId = new Map<string, number>()
  for (const repo of repos) {
    // A clone with its own row ranks by its own activity, not its project's.
    const checkoutId = getCheckoutOptionId(repo)
    const optionId = optionIds.has(checkoutId) ? checkoutId : getProjectIdentityKey(repo)
    for (const row of rowsByRepoId.get(repo.id) ?? []) {
      const at = row.lastActivityAt ?? 0
      if (isActivityOfRepo(row, repo) && at > (latestByOptionId.get(optionId) ?? 0)) {
        latestByOptionId.set(optionId, at)
      }
    }
  }
  const active = options.filter((option) => (latestByOptionId.get(option.id) ?? 0) > 0)
  active.sort((a, b) =>
    compareRecentRank(
      { hasActivity: true, ts: latestByOptionId.get(a.id) ?? 0 },
      { hasActivity: true, ts: latestByOptionId.get(b.id) ?? 0 }
    )
  )
  return active.map((option) => option.id)
}

/** Places options named in orderedIds first; remaining options follow in their original order. */
export function orderNewWorkspaceProjectsByIds<TOption extends { id: string }>(
  options: readonly TOption[],
  orderedIds: readonly string[]
): TOption[] {
  if (orderedIds.length === 0) {
    return [...options]
  }
  const position = new Map(orderedIds.map((id, index) => [id, index]))
  const positionOf = (option: TOption) => position.get(option.id) ?? orderedIds.length
  return [...options].sort((a, b) => positionOf(a) - positionOf(b))
}

/** Splits long project lists into Recent (up to 3), Projects, and Folders; below threshold stays flat. */
export function buildNewWorkspaceProjectSections<
  TProject extends { id: string },
  TGroup extends { id: string }
>(input: {
  projectItems: readonly TProject[]
  groupItems: readonly TGroup[]
  recentProjectIds: readonly string[]
  labels: { recent: string; projects: string; folders: string }
}): LauncherListSection<TProject | TGroup>[] | undefined {
  if (input.projectItems.length + input.groupItems.length < PROJECT_PICKER_SECTION_THRESHOLD) {
    return undefined
  }
  const projectById = new Map(input.projectItems.map((item) => [item.id, item]))
  const recent: TProject[] = []
  const recentIds = new Set<string>()
  for (const id of input.recentProjectIds) {
    if (recent.length >= PROJECT_PICKER_RECENT_LIMIT) {
      break
    }
    const item = projectById.get(id)
    if (item && !recentIds.has(id)) {
      recent.push(item)
      recentIds.add(id)
    }
  }
  const remainingProjects = input.projectItems.filter((item) => !recentIds.has(item.id))
  const sections: LauncherListSection<TProject | TGroup>[] = [
    { id: 'recent', title: input.labels.recent, items: recent },
    { id: 'projects', title: input.labels.projects, items: remainingProjects },
    { id: 'folders', title: input.labels.folders, items: input.groupItems }
  ]
  return sections.filter((section) => section.items.length > 0)
}
