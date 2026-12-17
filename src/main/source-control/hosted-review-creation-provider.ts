import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import type {
  HostedReviewCreationEligibility,
  HostedReviewProvider
} from '../../shared/source-control/hosted-review/hosted-review-contracts'
import type { HostedReviewCreationProvider } from '../../shared/source-control/hosted-review/hosted-review-creation-providers'
import { getEnterpriseGitHubRepoSlug } from '../github/repositories/github-enterprise-repository'
import { acquire, release } from '../github/execution/github-operation-slots'
import { extractExecError } from '../git/command-runner/process-capture/exec-error'
import { ghExecFileAsync } from '../git/command-runner/hosted-cli/gh-exec-file'
import { glabExecFileAsync } from '../git/command-runner/hosted-cli/glab-exec-file'
import { hostedReviewSshConnectionId } from './hosted-review-execution-host'
import {
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from './hosted-review-git-options'

async function isGitHubAuthenticated(
  repoPath: string,
  connectionId: string | null,
  options: HostedReviewExecutionOptions = {}
): Promise<boolean> {
  // Enterprise resolution already proved host authentication; avoid a redundant probe (#8312).
  if (await getEnterpriseGitHubRepoSlug(repoPath, connectionId, options)) {
    return true
  }
  await acquire()
  try {
    // Scope rate-limit breaker to the probed github.com host, independent of GH_HOST.
    const execOptions = connectionId
      ? { host: 'github.com' }
      : { cwd: repoPath, ...getHostedReviewLocalGitOptions(options), host: 'github.com' }
    try {
      await ghExecFileAsync(['auth', 'status', '--hostname', 'github.com', '--active'], execOptions)
      return true
    } catch (error) {
      const { stderr } = extractExecError(error)
      if (/unknown flag:\s*--active/i.test(stderr)) {
        await ghExecFileAsync(['auth', 'status', '--hostname', 'github.com'], execOptions)
        return true
      }
      return false
    }
  } catch {
    return false
  } finally {
    release()
  }
}

async function isGitLabAuthenticated(
  repoPath: string,
  connectionId: string | null,
  options: HostedReviewExecutionOptions = {}
): Promise<boolean> {
  const [
    { getProjectSlug },
    { acquire: acquireGlab, release: releaseGlab },
    { glabRepoExecOptions }
  ] = await Promise.all([
    import('../gitlab/projects/gitlab-project-slug'),
    import('../gitlab/requests/glab-request-admission'),
    import('../gitlab/projects/gitlab-project-ref-resolution')
  ])
  const projectRef = await getProjectSlug(repoPath, connectionId, options)
  if (!projectRef) {
    return false
  }
  await acquireGlab()
  try {
    await glabExecFileAsync(['auth', 'status', '--hostname', projectRef.host], {
      ...glabRepoExecOptions(repoPath, connectionId),
      ...(connectionId ? {} : getHostedReviewLocalGitOptions(options))
    })
    return true
  } catch {
    return false
  } finally {
    releaseGlab()
  }
}

export function reviewCopy(provider: HostedReviewProvider): {
  shortLabel: 'PR' | 'MR'
  reviewLabel: 'pull request' | 'merge request'
  providerName: string
  authInstruction: string
} {
  if (provider === 'gitcode') {
    return {
      shortLabel: 'PR',
      reviewLabel: 'pull request',
      providerName: 'GitCode',
      authInstruction: 'Run gc auth login'
    }
  }
  if (provider === 'gitlab') {
    return {
      shortLabel: 'MR',
      reviewLabel: 'merge request',
      providerName: 'GitLab',
      authInstruction: 'Run glab auth login'
    }
  }
  if (provider === 'azure-devops') {
    return {
      shortLabel: 'PR',
      reviewLabel: 'pull request',
      providerName: 'Azure DevOps',
      authInstruction: 'Set ORCA_AZURE_DEVOPS_TOKEN'
    }
  }
  if (provider === 'gitea') {
    return {
      shortLabel: 'PR',
      reviewLabel: 'pull request',
      providerName: 'Gitea',
      authInstruction: 'Set ORCA_GITEA_TOKEN and Gitea server URL in Settings > Integrations'
    }
  }
  if (provider === 'bitbucket') {
    return {
      shortLabel: 'PR',
      reviewLabel: 'pull request',
      providerName: 'Bitbucket',
      authInstruction: 'Connect Bitbucket in Settings > Integrations'
    }
  }
  return {
    shortLabel: 'PR',
    reviewLabel: 'pull request',
    providerName: 'GitHub',
    authInstruction: 'Run gh auth login'
  }
}

export async function getProviderAuthBlock(
  provider: HostedReviewCreationProvider,
  repoPath: string,
  executionHostId: ExecutionHostId,
  options: HostedReviewExecutionOptions
): Promise<
  | (Pick<
      HostedReviewCreationEligibility,
      'canCreate' | 'blockedReason' | 'nextAction' | 'gitCodeAccessFailure'
    > &
      Partial<Pick<HostedReviewCreationEligibility, 'reviewLookupOutcome'>>)
  | null
> {
  if (provider === 'gitcode') {
    const { gitCodeRequest } = await import('../gitcode/api-request')
    try {
      await gitCodeRequest('user', undefined, { repoPath, executionHostId, ...options })
      return null
    } catch (error) {
      const { gitCodeAccessFailure } = await import('../gitcode/connection-status')
      const failure = gitCodeAccessFailure(error)
      if (failure !== 'unauthorized') {
        return {
          canCreate: false,
          blockedReason: null,
          nextAction: null,
          gitCodeAccessFailure: failure,
          reviewLookupOutcome: 'unavailable'
        }
      }
    }
  } else if (await isProviderAuthenticated(provider, repoPath, executionHostId, options)) {
    return null
  }
  return { canCreate: false, blockedReason: 'auth_required', nextAction: 'authenticate' }
}

async function isProviderAuthenticated(
  provider: Exclude<HostedReviewCreationProvider, 'gitcode'>,
  repoPath: string,
  executionHostId: ExecutionHostId,
  options: HostedReviewExecutionOptions
): Promise<boolean> {
  if (provider === 'azure-devops') {
    return (
      await import('../azure-devops/pull-request-creation')
    ).isAzureDevOpsReviewCreationAuthenticated()
  }
  if (provider === 'gitea') {
    return (await import('../gitea/pull-request-creation')).isGiteaReviewCreationAuthenticated()
  }
  if (provider === 'bitbucket') {
    // Bitbucket authentication must not fall through to GitHub login requirements.
    return (
      await import('../bitbucket/pull-request-creation')
    ).isBitbucketReviewCreationAuthenticated()
  }
  // Only CLI-backed providers need host-routed Git reads; their CLIs run here. Token-backed providers do not touch the repo.
  const connectionId = hostedReviewSshConnectionId(executionHostId)
  if (provider === 'gitlab') {
    return isGitLabAuthenticated(repoPath, connectionId, options)
  }
  return isGitHubAuthenticated(repoPath, connectionId, options)
}
