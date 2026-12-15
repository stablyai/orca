import type {
  HostedReviewPropertiesParams,
  HostedReviewPropertiesResult
} from '../../../../shared/rpc-contract/source-control/hosted-review-params'
import { parseRoutableExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { readGitHubReviewAccess } from '../../../github/client/lookup/pr-review-access'
import { readGitLabReviewAccess } from '../../../gitlab/merge-requests/merge-request-access'
import { hostedReviewSshConnectionId } from '../../../source-control/hosted-review-execution-host'
import { getStoredRepoExecutionHostId } from '../../../workspaces/execution-host/repo-execution-host'
import { guardWslUncPathAccess } from '../../../wsl/filesystem/wsl-unc-access-gate'
import type { RuntimeHostedReviewCommands } from './runtime-hosted-review-commands'

export async function readHostedReviewProperties(
  deps: Pick<
    ConstructorParameters<typeof RuntimeHostedReviewCommands>[0],
    'resolveRepo' | 'getExecutionOptions'
  >,
  { repo: repoId, target }: HostedReviewPropertiesParams
): Promise<HostedReviewPropertiesResult> {
  const repo = await deps.resolveRepo(`id:${repoId}`)
  if (
    repo.kind === 'folder' ||
    (repo.executionHostId?.trim() && !parseRoutableExecutionHostId(repo.executionHostId))
  ) {
    throw new Error('Select a repository with a known project host.')
  }
  const connectionId = hostedReviewSshConnectionId(getStoredRepoExecutionHostId(repo))
  const options = deps.getExecutionOptions(repo, 'interactive')?.localGitExecOptions
  return guardWslUncPathAccess(
    repo.path,
    () =>
      target.provider === 'github'
        ? readGitHubReviewAccess(repo.path, target, connectionId, options)
        : readGitLabReviewAccess(repo.path, target, connectionId, options),
    { wslDistro: options?.wslDistro }
  )
}
