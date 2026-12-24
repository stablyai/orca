import type { AppState } from '@/store/types'
import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import { isTuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent-config'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getProjectHostSetupWorktreeMeta } from '../../../../../../shared/project/host-setup/project-host-setup-lookup'

export function projectNewTabAgentForHost(
  state: Pick<AppState, 'projects' | 'projectHostSetups' | 'repos'>,
  worktreeId: string | undefined,
  hostId: ExecutionHostId | null | undefined
) {
  if (!worktreeId || !hostId) {
    return null
  }
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const repo = getIndexedReposById(state.repos, repoId).find(
    (row) => getRepoExecutionHostId(row) === hostId
  )
  if (!repo) {
    return null
  }
  const { projectId } = getProjectHostSetupWorktreeMeta(state.projectHostSetups, repo)
  const agent = state.projects.find((project) => project.id === projectId)?.config?.agentDefaults
    ?.newTabAgent
  return isTuiAgent(agent) ? agent : null
}

export function projectNewTabAgent(state: AppState, worktreeId: string) {
  return projectNewTabAgentForHost(
    state,
    worktreeId,
    getResolvedExecutionHostIdForWorktree(state, worktreeId)
  )
}
