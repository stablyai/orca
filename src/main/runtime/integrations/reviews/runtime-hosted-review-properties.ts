import type {
  HostedReviewLabel,
  HostedReviewReviewerCandidates,
  HostedReviewPropertiesParams,
  HostedReviewPropertiesResult
} from '../../../../shared/rpc-contract/source-control/hosted-review-params'
import { parseRoutableExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { readGitHubReviewAccess } from '../../../github/client/lookup/pr-review-access'
import {
  readGitHubLabelCandidates,
  readGitHubReviewerCandidates
} from '../../../github/issues/issue-field-options'
import { readGitLabReviewAccess } from '../../../gitlab/merge-requests/merge-request-access'
import {
  readGitLabLabelCandidates,
  readGitLabReviewerCandidates
} from '../../../gitlab/projects/project-label-and-member-lookup'
import { hostedReviewSshConnectionId } from '../../../source-control/hosted-review-execution-host'
import { getStoredRepoExecutionHostId } from '../../../workspaces/execution-host/repo-execution-host'
import { guardWslUncPathAccess } from '../../../wsl/filesystem/wsl-unc-access-gate'
import type { RuntimeHostedReviewCommands } from './runtime-hosted-review-commands'

type Deps = Pick<
  ConstructorParameters<typeof RuntimeHostedReviewCommands>[0],
  'resolveRepo' | 'getExecutionOptions'
>
type Target = HostedReviewPropertiesParams['target']
type Run<T> = (
  repoPath: string,
  connectionId: string | null,
  options: Parameters<typeof readGitHubReviewAccess>[3]
) => Promise<T>

/** Runs a read for one exact review on the repository's own host. */
async function onReviewHost<T>(
  deps: Deps,
  repoId: string,
  github: (target: Extract<Target, { provider: 'github' }>) => Run<T>,
  gitlab: (target: Extract<Target, { provider: 'gitlab' }>) => Run<T>,
  target: Target
): Promise<T> {
  const repo = await deps.resolveRepo(`id:${repoId}`)
  if (
    repo.kind === 'folder' ||
    (repo.executionHostId?.trim() && !parseRoutableExecutionHostId(repo.executionHostId))
  ) {
    throw new Error('Select a repository with a known project host.')
  }
  const connectionId = hostedReviewSshConnectionId(getStoredRepoExecutionHostId(repo))
  const options = deps.getExecutionOptions(repo, 'interactive')?.localGitExecOptions
  const run = target.provider === 'github' ? github(target) : gitlab(target)
  return guardWslUncPathAccess(repo.path, () => run(repo.path, connectionId, options), {
    wslDistro: options?.wslDistro
  })
}

export function readHostedReviewProperties(
  deps: Deps,
  { repo, target }: HostedReviewPropertiesParams
): Promise<HostedReviewPropertiesResult> {
  return onReviewHost(
    deps,
    repo,
    (t) => (path, connectionId, options) => readGitHubReviewAccess(path, t, connectionId, options),
    (t) => (path, connectionId, options) => readGitLabReviewAccess(path, t, connectionId, options),
    target
  )
}

export function readHostedReviewLabelCandidates(
  deps: Deps,
  { repo, target }: HostedReviewPropertiesParams
): Promise<HostedReviewLabel[]> {
  return onReviewHost(
    deps,
    repo,
    (t) => (path, connectionId, options) =>
      readGitHubLabelCandidates(path, t.prRepo, connectionId, options),
    (t) => (path, connectionId, options) =>
      readGitLabLabelCandidates(path, t.projectRef, connectionId, options),
    target
  )
}

export function readHostedReviewReviewerCandidates(
  deps: Deps,
  { repo, target }: HostedReviewPropertiesParams
): Promise<HostedReviewReviewerCandidates> {
  return onReviewHost(
    deps,
    repo,
    (t) => (path, connectionId, options) =>
      readGitHubReviewerCandidates(path, t.prRepo, connectionId, options),
    (t) => (path, connectionId, options) =>
      readGitLabReviewerCandidates(path, t.projectRef, connectionId, options),
    target
  )
}
