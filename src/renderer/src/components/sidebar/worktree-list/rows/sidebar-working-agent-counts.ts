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
import { getProjectGroupHeaderKey } from '../../../../../../shared/sidebar-list/sections/group-keys'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo
} from '../../../../../../shared/sidebar-list/sections/project-grouping-index'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { agentRowFields } from '../../workspace-card/activity/worktree-agent-host-ownership'
import { getSharedWorktreeAgentRowsSelector } from '../../workspace-card/activity/worktree-agent-rows-projection'

export const workingAgentCountFields = [...agentRowFields, 'projects', 'projectHostSetups'] as const
type CountState = Pick<AppState, (typeof workingAgentCountFields)[number]>

function buildWorkingAgentCounts(state: CountState) {
  const byHost = new Map<ExecutionHostId, number>()
  const byProject = new Map<string, number>()
  const byProjectAndHost = new Map<string, Map<ExecutionHostId, number>>()
  const seen = new Set<string>()
  const repos = new Map(state.repos.map((repo) => [repo.id, repo]))
  const repoOf = createHostScopedRepoOf(state.repos, repos)
  const { projects, setups } = getProjectHostSetupProjectionFromState(state)
  const projectIndex = buildProjectGroupingIndex({
    projects,
    projectHostSetups: setups,
    groupingSettings: getProjectGroupingSettings(state.settings)
  })

  const addWorkspace = (worktreeId: string, hostId: ExecutionHostId, projectKey: string) => {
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
    byProject.set(projectKey, (byProject.get(projectKey) ?? 0) + count)
    const projectHosts = byProjectAndHost.get(projectKey) ?? new Map<ExecutionHostId, number>()
    projectHosts.set(hostId, (projectHosts.get(hostId) ?? 0) + count)
    byProjectAndHost.set(projectKey, projectHosts)
  }

  for (const worktree of getIndexedAllWorktrees(selectWorktreesByRepo(state))) {
    const repo = repoOf(worktree)
    const projectKey = getProjectGroupingForRepo(worktree.repoId, repos, projectIndex).key
    addWorkspace(worktree.id, getWorktreeExecutionHostId(worktree, repo), projectKey)
  }
  const groups = new Map(state.projectGroups.map((group) => [group.id, group]))
  for (const folder of selectFolderWorkspaces(state)) {
    const group = groups.get(folder.projectGroupId)
    if (group) {
      addWorkspace(
        folderWorkspaceKey(folder.id),
        getFolderWorkspaceHostId(folder, group, LOCAL_EXECUTION_HOST_ID),
        getProjectGroupHeaderKey(group.id)
      )
    }
  }
  return { byHost, byProject, byProjectAndHost }
}

let cached:
  | {
      state: CountState
      revision: number
      counts: ReturnType<typeof buildWorkingAgentCounts>
    }
  | undefined

// All mounted headers share one rollup per catalog and agent projection revision.
export function selectSidebarWorkingAgentCounts(state: CountState) {
  const revision = state.agentStatusByPaneKey.projection.worktreeChanges.cursor()
  if (
    cached &&
    cached.revision === revision &&
    workingAgentCountFields.every((field) => Object.is(cached?.state[field], state[field]))
  ) {
    return cached.counts
  }
  const counts = buildWorkingAgentCounts(state)
  cached = { state, revision, counts }
  return counts
}
