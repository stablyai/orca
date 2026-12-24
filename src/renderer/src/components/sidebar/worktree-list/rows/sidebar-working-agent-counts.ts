import { createContext } from 'react'
import { resolveRowProgramStatus } from '@/lib/program-status/agent-row-presentation'
import { getProjectHostSetupProjectionFromState } from '@/store/projects/project-host-setup-selector'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import type { AppState } from '@/store/types'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { agentRowDisplayDotState } from '../../../../../../shared/agent-row-dot-state'
import {
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getProjectGroupingSettings } from '../../../../../../shared/project/grouping/project-grouping-settings'
import { createHostScopedRepoOf } from '../../../../../../shared/sidebar-list/feed/sidebar-feed-index'
import { getFolderWorkspaceHostId } from '../../../../../../shared/sidebar-list/hosts/folder-workspace-host-id'
import type { OccurrenceSectionPath } from '../../../../../../shared/sidebar-list/lineage/worktree-occurrence-plan'
import { getProjectGroupOccurrencePaths } from '../../../../../../shared/sidebar-list/sections/project-group-sections'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo
} from '../../../../../../shared/sidebar-list/sections/project-grouping-index'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { agentRowFields } from '../../workspace-card/activity/worktree-agent-host-ownership'
import { getSharedWorktreeAgentRowsSelector } from '../../workspace-card/activity/worktree-agent-rows-projection'

export const workingAgentCountFields = [...agentRowFields, 'projects', 'projectHostSetups'] as const
export const SidebarWorkingAgentDefaultHost =
  createContext<ExecutionHostId>(LOCAL_EXECUTION_HOST_ID)
type CountState = Pick<AppState, (typeof workingAgentCountFields)[number]>

function buildWorkingAgentCounts(state: CountState, defaultHostId: ExecutionHostId) {
  const byHost = new Map<ExecutionHostId, number>()
  const byProject = new Map<string, number>()
  const byProjectAndHost = new Map<string, Map<ExecutionHostId, number>>()
  const seen = new Set<string>()
  const repos = new Map(state.repos.map((repo) => [repo.id, repo]))
  const repoOf = createHostScopedRepoOf(state.repos, repos)
  const groupPaths = getProjectGroupOccurrencePaths(state.projectGroups)
  const { projects, setups } = getProjectHostSetupProjectionFromState(state)
  const projectIndex = buildProjectGroupingIndex({
    projects,
    projectHostSetups: setups,
    groupingSettings: getProjectGroupingSettings(state.settings)
  })

  const addProjectCount = (projectKey: string, hostId: ExecutionHostId, count: number) => {
    byProject.set(projectKey, (byProject.get(projectKey) ?? 0) + count)
    const projectHosts = byProjectAndHost.get(projectKey) ?? new Map<ExecutionHostId, number>()
    projectHosts.set(hostId, (projectHosts.get(hostId) ?? 0) + count)
    byProjectAndHost.set(projectKey, projectHosts)
  }

  const addWorkspace = (
    worktreeId: string,
    hostId: ExecutionHostId,
    groupPath: OccurrenceSectionPath | undefined,
    projectKey?: string
  ) => {
    const identity = composeWorktreeHostIdentity(hostId, worktreeId)
    if (seen.has(identity)) {
      return
    }
    seen.add(identity)
    let count = 0
    for (const agent of getSharedWorktreeAgentRowsSelector(worktreeId, hostId)(state)) {
      const dot = resolveRowProgramStatus(agent).dotStateOverride ?? agentRowDisplayDotState(agent)
      if (dot === 'working') {
        count += 1
      }
    }
    if (count === 0) {
      return
    }
    byHost.set(hostId, (byHost.get(hostId) ?? 0) + count)
    if (projectKey) {
      addProjectCount(projectKey, hostId, count)
    }
    for (let group = groupPath; group; group = group.parent) {
      addProjectCount(group.key, hostId, count)
    }
  }

  for (const worktree of getIndexedAllWorktrees(selectWorktreesByRepo(state))) {
    const repo = repoOf(worktree)
    const project = getProjectGroupingForRepo(worktree.repoId, repos, projectIndex)
    const groupId = project.repo?.projectGroupId
    addWorkspace(
      worktree.id,
      getWorktreeExecutionHostId(worktree, repo, defaultHostId),
      groupId ? groupPaths.get(groupId) : undefined,
      project.key
    )
  }
  const groups = new Map(state.projectGroups.map((group) => [group.id, group]))
  for (const folder of selectFolderWorkspaces(state)) {
    const group = groups.get(folder.projectGroupId)
    if (group) {
      addWorkspace(
        folderWorkspaceKey(folder.id),
        getFolderWorkspaceHostId(folder, group, defaultHostId),
        groupPaths.get(group.id)
      )
    }
  }
  return { byHost, byProject, byProjectAndHost }
}

let cached:
  | {
      state: CountState
      defaultHostId: ExecutionHostId
      revision: number
      counts: ReturnType<typeof buildWorkingAgentCounts>
    }
  | undefined

// All mounted headers share one rollup per catalog and agent projection revision.
export function selectSidebarWorkingAgentCounts(state: CountState, defaultHostId: ExecutionHostId) {
  const revision = state.agentStatusByPaneKey.projection.worktreeChanges.cursor()
  if (
    cached &&
    cached.defaultHostId === defaultHostId &&
    cached.revision === revision &&
    workingAgentCountFields.every((field) => Object.is(cached?.state[field], state[field]))
  ) {
    return cached.counts
  }
  const counts = buildWorkingAgentCounts(state, defaultHostId)
  cached = { state, defaultHostId, revision, counts }
  return counts
}
