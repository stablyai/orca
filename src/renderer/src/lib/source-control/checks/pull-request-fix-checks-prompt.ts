import { appStoreActions } from '@/store/actions'
import { canUseGitHubRepoContext } from '@/lib/work-items/github/github-source-runtime-context'
import {
  buildFixBrokenChecksPrompt,
  collectFixChecksPromptDetails,
  hasGitHubCheckHandle
} from '#shared/source-control/checks/pr-checks-fix-prompt'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'

/** For a pull request opened from Tasks. Like the Checks panel, it gives the agent the failed jobs' logs. */
export async function buildPullRequestFixChecksPrompt(args: {
  item: GitHubWorkItem
  checks: PRCheckDetail[]
  repoId: string
  repoPath: string | null
  prRepo: GitHubRepositoryIdentity | null
  sourceContext?: TaskSourceContext | null
}): Promise<string> {
  const { item, checks, repoId, repoPath, prRepo, sourceContext } = args
  const canLoadDetails = canUseGitHubRepoContext(repoPath, sourceContext)
  return buildFixBrokenChecksPrompt({
    reviewKind: 'PR',
    reviewNumber: item.number,
    reviewTitle: item.title,
    reviewUrl: item.url,
    checks,
    checkRunDetailsByCheckKey: await collectFixChecksPromptDetails(checks, async (check) =>
      canLoadDetails && hasGitHubCheckHandle(check)
        ? appStoreActions.fetchPRCheckDetails(
            repoPath ?? '',
            {
              checkRunId: check.checkRunId,
              workflowRunId: check.workflowRunId,
              checkName: check.name,
              url: check.url,
              prRepo
            },
            { repoId, sourceContext, wakeWslDistro: true }
          )
        : null
    )
  })
}
