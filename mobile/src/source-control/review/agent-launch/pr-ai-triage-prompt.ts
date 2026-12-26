import {
  buildFixBrokenChecksPrompt,
  collectFixChecksPromptDetails,
  hasGitHubCheckHandle
} from '../../../../../src/shared/source-control/checks/pr-checks-fix-prompt'
import type { PRInfo } from '../../../../../src/shared/github/pull-requests/pull-request-types'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { GitLabProjectRef } from '../../../../../src/shared/gitlab/gitlab-types'
import {
  gitLabJobCanHaveTrace,
  gitLabJobTraceToCheckRunDetails
} from '../../../../../src/shared/source-control/checks/gitlab/gitlab-job-trace-check-details'
import { fetchGitLabJobTrace } from '../pull-request/mobile-gitlab-mr-rpc'
import { fetchPRCheckDetails } from '../github-operations/github-pr-rpc'
import { splitWorktreeIdForFilesystem } from '../../../../../src/shared/worktree/id'
import { buildResolvePullRequestConflictsPrompt } from '../../../../../src/shared/source-control/recovery/source-control-conflict-prompts'
import type {
  PRCheckDetail,
  PRCheckRunDetails
} from '../../../../../src/shared/github/checks/check-types'

// Like desktop, the agent gets the failing steps' log tails, not just check names.
export async function buildFixChecksPrompt(input: {
  provider?: 'github' | 'gitlab'
  prNumber: number
  prTitle: string
  prUrl: string
  checks: PRCheckDetail[]
  loadCheckDetails: (check: PRCheckDetail) => Promise<PRCheckRunDetails | null>
}): Promise<string> {
  return buildFixBrokenChecksPrompt({
    reviewKind: input.provider === 'gitlab' ? 'MR' : 'PR',
    reviewNumber: input.prNumber,
    reviewTitle: input.prTitle,
    reviewUrl: input.prUrl,
    checks: input.checks,
    checkRunDetailsByCheckKey: await collectFixChecksPromptDetails(
      input.checks,
      input.loadCheckDetails
    )
  })
}

// The PR's failing checks with their log tails, read from the host one check at a time.
export function buildPrFixChecksPrompt(input: {
  client: RpcClient | null
  worktreeId: string
  provider?: 'github' | 'gitlab'
  gitlabProject?: GitLabProjectRef | null
  pr: PRInfo
  checks: PRCheckDetail[]
}): Promise<string> {
  const { client, worktreeId, provider = 'github', gitlabProject = null, pr } = input
  return buildFixChecksPrompt({
    provider,
    prNumber: pr.number,
    prTitle: pr.title,
    prUrl: pr.url,
    checks: input.checks,
    loadCheckDetails: async (check) => {
      if (!client) {
        return null
      }
      if (typeof check.gitlabJobId === 'number') {
        if (!gitLabJobCanHaveTrace(check)) {
          return null
        }
        const outcome = await fetchGitLabJobTrace(client, worktreeId, {
          jobId: check.gitlabJobId,
          projectRef: check.gitlabJobProjectRef ?? gitlabProject
        })
        return outcome.ok
          ? gitLabJobTraceToCheckRunDetails(check, outcome.result, {
              emptyTrace: 'No job log available yet.'
            })
          : null
      }
      if (provider === 'gitlab' || !hasGitHubCheckHandle(check)) {
        return null
      }
      const outcome = await fetchPRCheckDetails(client, worktreeId, {
        checkRunId: check.checkRunId,
        workflowRunId: check.workflowRunId,
        checkName: check.name,
        url: check.url,
        prRepo: pr.prRepo ?? null,
        wakeWslDistro: true
      })
      return outcome.ok ? outcome.result : null
    }
  })
}

export function buildResolveConflictsPrompt(input: {
  prNumber: number
  provider?: 'github' | 'gitlab'
  baseRef?: string | null
  baseRemote?: string
  files: string[]
  worktreeId: string
}): string {
  return buildResolvePullRequestConflictsPrompt({
    reviewKind: input.provider === 'gitlab' ? 'MR' : 'PR',
    baseRef: input.baseRef ?? undefined,
    baseRemote: input.baseRemote,
    entries: input.files.map((path) => ({ path })),
    worktreePath: splitWorktreeIdForFilesystem(input.worktreeId)?.worktreePath ?? null
  })
}
