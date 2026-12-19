import { createHash } from 'node:crypto'
import type {
  AccountGrantPutParamsValue,
  WorkerAccountAgent
} from '../../../../shared/orchestration/worker-accounts/worker-account-grant'
import type {
  WorkerReviewChoice,
  WorkerReviewPolicyValue
} from '../../../../shared/orchestration/worker-accounts/worker-review-policy'
import type { CredentialGatewayGitScope } from '../../../credential-gateway/credential-gateway-launch-tokens'
import type { OrcaRuntimeService } from '../../orca-runtime'
import {
  grantIdFor,
  grantGatewayLaunch,
  gatewayIssuer,
  type ReviewHandout
} from './worker-account-grant-send'
import { hostMayUseCoordinatorAccounts } from './worker-account-trust'

/** The agents a review may run as; each gets its own token. */
export const REVIEW_AGENTS: readonly WorkerAccountAgent[] = ['claude', 'codex']

/** Stable per start and agent, so a retried start re-puts the same review grant. */
export function reviewGrantIdFor(requestKey: string, agent: WorkerAccountAgent): string {
  const digest = createHash('sha256').update(`review\n${agent}\n${requestKey}`).digest('hex')
  return `review-${digest.slice(0, 32)}`
}

/** Every gateway grant a start can leave on its host: the worker's own and its review tokens. All
 *  end together when the Dispatch settles, is stopped or abandoned. */
export function startGatewayGrantIds(requestKey: string): string[] {
  return [
    grantIdFor(requestKey),
    ...REVIEW_AGENTS.map((agent) => reviewGrantIdFor(requestKey, agent))
  ]
}

export type ReviewGrant = { agent: WorkerAccountAgent; grantId: string; accountId: string }

/**
 * Review launch tokens for one start (§7.8): per reviewer agent, a gateway token bound to the start's
 * grant family, reading the worker's repositories (never pushing) and using the model routes. Put on
 * the host like any grant; the host's review runs present them, never the worker. Empty when the
 * gateway is off, the host may not use this coordinator's accounts, or the server takes no grants.
 */
export async function grantReviewLaunches(args: {
  runtime: Pick<OrcaRuntimeService, 'getAccountsSnapshot'>
  server: { name: string; environmentId: string; peerFingerprint: string }
  requestKey: string
  reviewers: readonly WorkerAccountAgent[]
  /** The worker's own scope; the review keeps only what it may read. */
  gitScope: CredentialGatewayGitScope | null
  serverTakesGrants: boolean
  send: (grant: AccountGrantPutParamsValue, timeoutMs: number) => Promise<unknown>
}): Promise<ReviewGrant[]> {
  const { server } = args
  const readOnly: CredentialGatewayGitScope | null = args.gitScope
    ? { read: args.gitScope.read, push: null, protectedBranches: [] }
    : null
  const gateway = gatewayIssuer(readOnly, server.environmentId, server.peerFingerprint, false)
  if (
    !gateway ||
    !args.serverTakesGrants ||
    !hostMayUseCoordinatorAccounts(server.environmentId, server.peerFingerprint)
  ) {
    return []
  }
  const grants: ReviewGrant[] = []
  for (const agent of new Set(args.reviewers)) {
    const grantId = reviewGrantIdFor(args.requestKey, agent)
    const ref = await grantGatewayLaunch({
      runtime: args.runtime,
      // No `account`: the coordinator's selected account, as for the worker's own start.
      params: {},
      serverName: server.name,
      grantId,
      hostMayUseGateway: true,
      agent,
      gateway,
      send: args.send
    }).catch(() => {
      // Its put carries a token, so only that it failed is told; the worker starts without it.
      console.warn(`[orchestration] no ${agent} review token for ${server.name}`)
      return undefined
    })
    if (ref) {
      grants.push({ agent, grantId, accountId: ref.accountId })
    }
  }
  return grants
}

/** A start a review policy is asked for: where it runs and what it works in. */
export type ReviewPolicyStart = {
  environmentId: string
  repo?: string
  worktree?: string
  from?: string
}

type ReviewPolicySource = (start: ReviewPolicyStart) => Promise<WorkerReviewChoice | null>

// Until the review bot installs its own, no workspace is opted in.
let policySource: ReviewPolicySource = async () => null

export function installWorkerReviewPolicySource(source: ReviewPolicySource | null): void {
  policySource = source ?? (async () => null)
}

/**
 * The review handout for one remote start: the review bot's choice for its workspace, plus a review
 * grant per reviewer agent. No grant (gateway off, host not trusted with accounts) means no policy:
 * a review with nothing to run on is not handed out.
 */
export function reviewHandoutFor(
  runtime: Pick<OrcaRuntimeService, 'getAccountsSnapshot'>,
  server: { name: string; environmentId: string; peerFingerprint: string },
  requestKey: string,
  start: Omit<ReviewPolicyStart, 'environmentId'>
): ReviewHandout {
  return async ({ gitScope, serverTakesGrants, send }) => {
    const choice = await policySource({ ...start, environmentId: server.environmentId })
    if (!choice || choice.reviewers.length === 0) {
      return null
    }
    // Reviewers that run their own CLI on the host need no token from here.
    const agents = REVIEW_AGENTS.filter((agent) =>
      choice.reviewers.some((reviewer) => reviewer.agent === agent)
    )
    const grants = await grantReviewLaunches({
      runtime,
      server,
      requestKey,
      reviewers: agents,
      gitScope,
      serverTakesGrants,
      send
    })
    const policy: WorkerReviewPolicyValue = {
      reviewers: choice.reviewers.map((reviewer) => reviewer.id),
      grants
    }
    // A model reviewer without its grant cannot run here: leave the policy out rather than half of it.
    return grants.length === agents.length ? policy : null
  }
}
