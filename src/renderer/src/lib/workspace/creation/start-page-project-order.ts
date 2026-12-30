import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { getRepoHostIdentityForParts } from '#shared/repository/repo-host-identity'
import {
  folderWorkspaceKey,
  getActiveSidebarWorkspaceId
} from '#shared/workspace/identity/workspace-scope'
import { getWorktreeVisitTimestamp } from '@/lib/workspace/activation/worktree-visit-recency'
import type { AppState } from '@/store/types'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  NEW_WORKSPACE_PROJECT_GROUP_OPTION_PREFIX,
  type NewWorkspaceProjectOption
} from './new-workspace-project-options'

export type StartPageProjects = {
  ranked: readonly NewWorkspaceProjectOption[]
  recentIds: readonly string[]
  followSidebar?: boolean
  onFollowSidebarChange?: (checked: boolean) => void
}

type ProjectHistory = Pick<
  AppState,
  | 'activeWorkspaceExecutionHostId'
  | 'activeWorkspaceKey'
  | 'activeWorktreeId'
  | 'folderWorkspaces'
  | 'lastVisitedAtByWorktreeId'
  | 'projectHostSetups'
  | 'worktreesByRepo'
>

/** Visits reflect the user's choices. New workspace creation breaks ties before the picker's name order. */
export function startPageProjectOrder(
  state: ProjectHistory,
  options: readonly NewWorkspaceProjectOption[],
  seedRepoId: string | null
): (listed: readonly NewWorkspaceProjectOption[]) => StartPageProjects {
  const byOwner = new Map<string, string>()
  const byRepo = new Map<string, string | null>()
  const register = (repoId: string, hostId: string, optionId: string) => {
    const owner = getRepoHostIdentityForParts(repoId, hostId)
    if (!byOwner.has(owner)) {
      byOwner.set(owner, optionId)
      const known = byRepo.get(repoId)
      byRepo.set(repoId, known === undefined || known === optionId ? optionId : null)
    }
  }
  // A checkout can have its own chip. Other hosts share the project chip.
  for (const option of options) {
    if (option.kind === 'project' && option.repo) {
      register(option.repo.id, getRepoExecutionHostId(option.repo), option.id)
    }
  }
  for (const setup of state.projectHostSetups) {
    if (setup.setupState === 'ready') {
      register(setup.repoId, setup.hostId, setup.projectId)
    }
  }
  const optionFor = (id: string, hostId?: string | null) =>
    (hostId ? byOwner.get(getRepoHostIdentityForParts(id, hostId)) : undefined) ?? byRepo.get(id)
  const visits = new Map<string, number>()
  const created = new Map<string, number>()
  const remember = (id: string, visitedAt: number | undefined, createdAt: number | undefined) => {
    visits.set(id, Math.max(visits.get(id) ?? 0, visitedAt ?? 0))
    created.set(id, Math.max(created.get(id) ?? 0, createdAt ?? 0))
  }
  const active = getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId)
  const host = state.activeWorkspaceExecutionHostId
  const visitsById = state.lastVisitedAtByWorktreeId
  let current = seedRepoId ? optionFor(seedRepoId, host) : null
  for (const rows of Object.values(selectWorktreesByRepo(state))) {
    for (const row of rows) {
      if (row.isArchived || row.isBare || row.botOwner || row.orchestrationProvenance) {
        continue
      }
      const id = optionFor(row.repoId, row.hostId) ?? row.projectId
      if (id) {
        remember(id, getWorktreeVisitTimestamp(visitsById, row), row.createdAt)
        if (!current && row.id === active && (!host || host === row.hostId)) {
          current = id
        }
      }
    }
  }
  for (const folder of selectFolderWorkspaces(state)) {
    if (folder.isArchived || folder.botOwner || folder.orchestrationProvenance) {
      continue
    }
    const id = NEW_WORKSPACE_PROJECT_GROUP_OPTION_PREFIX + folder.projectGroupId
    const owner = { id: folderWorkspaceKey(folder.id), hostId: getRepoExecutionHostId(folder) }
    remember(id, getWorktreeVisitTimestamp(visitsById, owner), folder.createdAt)
    if (owner.id === active && (!host || host === owner.hostId)) {
      current = id
    }
  }
  return (listed) => {
    const ranked = listed.toSorted(
      (a, b) =>
        Number(b.id === current) - Number(a.id === current) ||
        (visits.get(b.id) ?? 0) - (visits.get(a.id) ?? 0) ||
        (created.get(b.id) ?? 0) - (created.get(a.id) ?? 0)
    )
    const recentIds = ranked
      .filter(({ id }) => id === current || visits.get(id) || created.get(id))
      .map(({ id }) => id)
    return { ranked, recentIds }
  }
}
