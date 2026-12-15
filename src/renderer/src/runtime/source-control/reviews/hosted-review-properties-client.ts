import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { RuntimeCapability } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import type {
  HostedReviewPropertiesParams,
  HostedReviewPropertiesResult
} from '../../../../../shared/rpc-contract/source-control/hosted-review-params'
import {
  HOSTED_REVIEW_PROPERTIES_RUNTIME_CAPABILITY,
  MOBILE_GITHUB_MARK_PR_DRAFT_RUNTIME_CAPABILITY
} from '../../../../../shared/source-control/runtime/source-control-runtime-capabilities'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { forgeCredentialTarget } from '../forge/forge-credential-target'

async function callHostedReview<TResult>(
  repo: Repo,
  method: string,
  params: unknown,
  requiredCapability: RuntimeCapability,
  updateRequired: string,
  background = false
): Promise<TResult> {
  if (repo.kind === 'folder') {
    throw new Error('Select a Git repository before editing review properties.')
  }
  const target = forgeCredentialTarget({
    repoOwnerExecutionHostId: repo.executionHostId?.trim() || getRepoExecutionHostId(repo)
  })
  return callRuntimeRpc<TResult>(target, method, params, {
    timeoutMs: 30_000,
    background,
    ...(target.kind === 'environment' && {
      paramsForStatus: (status) => {
        if (!status?.capabilities?.includes(requiredCapability)) {
          throw new Error(updateRequired)
        }
        return params
      }
    })
  })
}

export function readHostedReviewProperties(
  repo: Repo,
  target: HostedReviewPropertiesParams['target']
): Promise<HostedReviewPropertiesResult> {
  return callHostedReview(
    repo,
    'hostedReview.properties',
    { repo: repo.id, target } satisfies HostedReviewPropertiesParams,
    HOSTED_REVIEW_PROPERTIES_RUNTIME_CAPABILITY,
    'Reading review access requires a newer Orca server. Update the server and try again.',
    true
  )
}

export function markGitHubHostedReviewDraft(
  repo: Repo,
  target: Extract<HostedReviewPropertiesParams['target'], { provider: 'github' }>
): Promise<{ ok: true } | { ok: false; error: string }> {
  return callHostedReview(
    repo,
    'github.markPRDraft',
    { repo: `id:${repo.id}`, prNumber: target.number, prRepo: target.prRepo },
    MOBILE_GITHUB_MARK_PR_DRAFT_RUNTIME_CAPABILITY,
    'Marking a pull request as draft requires a newer Orca server. Update the server and try again.'
  )
}
