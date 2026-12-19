import {
  githubRepoContext,
  withGitHubRepoExecution
} from '../github/repositories/github-repository-identity'
import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import {
  cachedHostedReviewOutcome,
  type HostedReviewForBranchOutcome,
  type HostedReviewInfo
} from '../../shared/source-control/hosted-review/hosted-review-contracts'
import { assertRemoteUrlReadable } from '../git/remotes/remote-url-probe'
import { forgetGiteaPullRequestReads } from '../gitea/pull-request-read-forgetting'
import type { ForgeProviderId } from './forge-provider'
import { getForgeProviderForRepository } from './forge-provider-detection'
import { hostedReviewSshConnectionId } from './hosted-review-execution-host'
import { readHostedReviewBranchCache } from './hosted-review-branch-cache'
import {
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from './hosted-review-git-options'

function reviewLinkForProvider(
  input: Parameters<typeof readHostedReviewForBranch>[0],
  provider: ForgeProviderId
): {
  linkedReviewNumber?: number | null
  fallbackReviewNumber?: number | null
  linkedReviewUrl?: string
} {
  switch (provider) {
    case 'github':
      return {
        linkedReviewNumber: input.linkedGitHubPR ?? null,
        fallbackReviewNumber: input.linkedGitHubPR == null ? (input.fallbackGitHubPR ?? null) : null
      }
    case 'gitlab':
      return { linkedReviewNumber: input.linkedGitLabMR ?? null }
    case 'bitbucket':
      return { linkedReviewNumber: input.linkedBitbucketPR ?? null }
    case 'azure-devops':
      return { linkedReviewNumber: input.linkedAzureDevOpsPR ?? null }
    case 'gitcode':
      return input.linkedGitCodePRUrl ? { linkedReviewUrl: input.linkedGitCodePRUrl } : {}
    case 'gitea':
      return { linkedReviewNumber: input.linkedGiteaPR ?? null }
  }
}

export async function getHostedReviewForBranch(
  input: Parameters<typeof readHostedReviewForBranch>[0]
): Promise<HostedReviewInfo | null> {
  return (await readHostedReviewForBranch(input)).review
}

export async function readHostedReviewForBranch(
  input: {
    repoPath: string
    executionHostId: ExecutionHostId
    branch: string
    creationBaseBranch?: string
    linkedGitCodePRUrl?: string
    linkedGitHubPR?: number | null
    fallbackGitHubPR?: number | null
    linkedGitLabMR?: number | null
    linkedBitbucketPR?: number | null
    linkedAzureDevOpsPR?: number | null
    linkedGiteaPR?: number | null
    currentHeadOid?: string | null
    /** Selected-worktree surfaces earn per-minute pacing (#11532). */
    active?: boolean
    force?: boolean
    userRefresh?: boolean
    requireFreshAbsence?: boolean
  } & HostedReviewExecutionOptions
): Promise<HostedReviewForBranchOutcome> {
  const branchName = input.branch.replace(/^refs\/heads\//, '').trim()
  // Detached HEAD skips branch lookup but still permits exact provider ids.
  if (
    !branchName &&
    !input.linkedGitCodePRUrl &&
    input.linkedGitHubPR == null &&
    input.fallbackGitHubPR == null &&
    input.linkedGitLabMR == null &&
    input.linkedBitbucketPR == null &&
    input.linkedAzureDevOpsPR == null &&
    input.linkedGiteaPR == null
  ) {
    return cachedHostedReviewOutcome(null)
  }

  const connectionId = hostedReviewSshConnectionId(input.executionHostId)
  return withGitHubRepoExecution(
    input.repoPath,
    connectionId,
    getHostedReviewLocalGitOptions(input),
    async () => {
      const context = githubRepoContext(
        input.repoPath,
        connectionId,
        getHostedReviewLocalGitOptions(input)
      )
      return lookup({
        ...input,
        localGitExecOptions: {
          ...getHostedReviewLocalGitOptions(input),
          ghAccount: context.ghAccount
        }
      })
    }
  )

  function lookup(resolvedInput: Parameters<typeof readHostedReviewForBranch>[0]) {
    const headOid = input.currentHeadOid?.trim() || null
    // Cache review API results by the resolved account and execution identity (#11532).
    return readHostedReviewBranchCache(
      { ...resolvedInput, branch: branchName },
      {
        headOid,
        ...(input.active === true ? { active: true } : {}),
        ...(input.force === true ? { force: true } : {}),
        ...(input.userRefresh === true ? { userRefresh: true } : {}),
        ...(input.requireFreshAbsence === true ? { requireFreshAbsence: true } : {})
      },
      async () => {
        const provider = await getForgeProviderForRepository({
          repoPath: input.repoPath,
          executionHostId: input.executionHostId,
          ...(input.localGitExecOptions ? { localGitExecOptions: input.localGitExecOptions } : {})
        })
        if (!provider) {
          // Detection swallows errors; probe reachability first so timeouts/relay loss cannot cache definitive no-review (P1-D).
          await assertRemoteUrlReadable({
            repoPath: input.repoPath,
            // The probe is the leaf that still dials: it takes the SSH target, not the host id.
            connectionId: hostedReviewSshConnectionId(input.executionHostId),
            ...getHostedReviewLocalGitOptions(input)
          })
          return null
        }
        const link = reviewLinkForProvider(input, provider.id)
        if (
          !branchName &&
          !link.linkedReviewUrl &&
          link.linkedReviewNumber == null &&
          link.fallbackReviewNumber == null
        ) {
          return null
        }
        const providerOptions = provider.id === 'github' ? resolvedInput : input
        if (input.userRefresh === true && provider.id === 'gitea') {
          await forgetGiteaPullRequestReads({
            repoPath: input.repoPath,
            executionHostId: input.executionHostId,
            localGitExecOptions: getHostedReviewLocalGitOptions(input)
          })
        }
        return provider.getReviewForBranch({
          repoPath: input.repoPath,
          executionHostId: input.executionHostId,
          branch: branchName,
          ...(input.creationBaseBranch ? { creationBaseBranch: input.creationBaseBranch } : {}),
          ...(providerOptions.localGitExecOptions
            ? { localGitExecOptions: providerOptions.localGitExecOptions }
            : {}),
          currentHeadOid: headOid,
          ...(input.userRefresh === true ? { userRefresh: true } : {}),
          ...link
        })
      }
    )
  }
}
