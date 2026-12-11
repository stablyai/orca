// "Continue in my own workspace": a normal Orca workspace started from the bot's work branch, on
// the person's own agent and login. The bot's workspace is left as it is.
import { useAppStore } from '@/store'
import { githubSlugForRepo } from '@/lib/cloud-environment-agent-launch'
import { isGitRepoKind } from '../../../../shared/repository/repo-kind'
import type { WorkspaceView } from '../../../../shared/cloud-bots/cloud-bots-run-wire'

export function workBranchName(workRef: string): string {
  return workRef.replace(/^refs\/heads\//, '')
}

export function continueCloudBotWorkInOwnWorkspace(
  repoFullName: string,
  workspace: WorkspaceView
): void {
  const state = useAppStore.getState()
  const slug = repoFullName.toLowerCase()
  const local = state.repos.find(
    (repo) => isGitRepoKind(repo) && !repo.connectionId && githubSlugForRepo(repo) === slug
  )
  state.openModal('new-workspace-composer', {
    ...(local ? { initialRepoId: local.id } : { initialCloudGitHubRepo: repoFullName }),
    initialBaseBranch: workBranchName(workspace.workRef),
    telemetrySource: 'unknown'
  })
}
