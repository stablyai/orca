import type { AppState } from '@/store/types'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import { isTuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent-config'

export function projectNewTabAgent(
  state: Pick<AppState, 'projects' | 'projectHostSetups'>,
  worktreeId?: string
) {
  if (!worktreeId) {
    return null
  }
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const setup = state.projectHostSetups.find((entry) => entry.repoId === repoId)
  const project = setup
    ? state.projects.find((entry) => entry.id === setup.projectId)
    : state.projects.find((entry) => entry.sourceRepoIds.includes(repoId))
  const agent = project?.config?.agentDefaults?.newTabAgent
  return isTuiAgent(agent) ? agent : null
}
