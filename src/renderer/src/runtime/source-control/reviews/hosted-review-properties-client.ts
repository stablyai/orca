import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { RuntimeCapability } from '#shared/remote-runtime/protocol/protocol-version'
import type {
  HostedReviewLabel,
  HostedReviewPropertiesParams,
  HostedReviewPropertiesResult,
  HostedReviewReviewerCandidates
} from '#shared/rpc-contract/source-control/hosted-review-params'
import {
  HOSTED_REVIEW_LABEL_CANDIDATES_RUNTIME_CAPABILITY,
  HOSTED_REVIEW_PROPERTIES_RUNTIME_CAPABILITY,
  HOSTED_REVIEW_REVIEWER_CANDIDATES_RUNTIME_CAPABILITY,
  MOBILE_GITHUB_MARK_PR_DRAFT_RUNTIME_CAPABILITY
} from '#shared/source-control/runtime/source-control-runtime-capabilities'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentCapabilityProof } from '../../rpc/compatibility/runtime-capability-proof'
import { forgeCredentialTarget } from '../forge/forge-credential-target'

/** The owner's server predates the method; callers keep offering its older writes. */
export class HostedReviewUpdateRequiredError extends Error {}

type HostedReviewPropertiesMethod =
  | 'hostedReview.properties'
  | 'hostedReview.labelCandidates'
  | 'hostedReview.reviewerCandidates'
  | 'github.markPRDraft'

async function callHostedReview<TResult>(
  repo: Repo,
  method: HostedReviewPropertiesMethod,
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
  const timeoutMs = 30_000
  if (target.kind === 'local') {
    return callRuntimeRpc<TResult>(target, method, params, { timeoutMs, background })
  }
  const proof = await runtimeEnvironmentCapabilityProof(
    target.environmentId,
    requiredCapability,
    timeoutMs,
    { background }
  )
  if (!proof.supported) {
    throw new HostedReviewUpdateRequiredError(updateRequired)
  }
  return callRuntimeRpc<TResult>(target, method, params, {
    timeoutMs,
    background,
    expectedEnvironmentPairingRevision: proof.pairingRevision,
    expectedEnvironmentRuntimeId: proof.runtimeId
  })
}

/** `userAction`: Refresh or Retry, which may wake an idle host; automatic reads never do. */
export function readHostedReviewProperties(
  repo: Repo,
  target: HostedReviewPropertiesParams['target'],
  { userAction = false }: { userAction?: boolean } = {}
): Promise<HostedReviewPropertiesResult> {
  return callHostedReview(
    repo,
    'hostedReview.properties',
    { repo: repo.id, target } satisfies HostedReviewPropertiesParams,
    HOSTED_REVIEW_PROPERTIES_RUNTIME_CAPABILITY,
    'Reading review access requires a newer Orca server. Update the server and try again.',
    !userAction
  )
}

/** Every label the review's repository or project offers; read only when the picker opens. */
export function readHostedReviewLabelCandidates(
  repo: Repo,
  target: HostedReviewPropertiesParams['target']
): Promise<HostedReviewLabel[]> {
  return callHostedReview(
    repo,
    'hostedReview.labelCandidates',
    { repo: repo.id, target } satisfies HostedReviewPropertiesParams,
    HOSTED_REVIEW_LABEL_CANDIDATES_RUNTIME_CAPABILITY,
    'Editing labels requires a newer Orca server. Update the server and try again.'
  )
}

/** People (and GitHub teams, when listable) who may review; read only when the picker opens. */
export function readHostedReviewReviewerCandidates(
  repo: Repo,
  target: HostedReviewPropertiesParams['target']
): Promise<HostedReviewReviewerCandidates> {
  return callHostedReview(
    repo,
    'hostedReview.reviewerCandidates',
    { repo: repo.id, target } satisfies HostedReviewPropertiesParams,
    HOSTED_REVIEW_REVIEWER_CANDIDATES_RUNTIME_CAPABILITY,
    'Requesting reviewers requires a newer Orca server. Update the server and try again.'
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
