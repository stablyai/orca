import type {
  WorkerReviewChoice,
  WorkerReviewPolicyValue
} from '../../../../shared/orchestration/worker-accounts/worker-review-policy'
import { deleteStoredGatewayLaunches } from '../../../credential-gateway/credential-gateway-launch-store'
import { getCredentialGateway } from '../../../credential-gateway/credential-gateway-runtime'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { getRemoteDispatch } from '../db/remote-owned/remote-dispatch-records'
import { getRemotePlacement } from '../db/remote-owned/remote-placement-hold'
import { getOpenRemoteRunLink } from '../db/remote-owned/remote-run-links'
import { callRemoteOwnedServer } from '../federation/remote-owned/remote-owned-calls'
import { remoteServerName } from '../federation/remote-owned/remote-owned-reads'
import { OrchestrationError } from '../orchestration-error'
import { grantIdFor } from './worker-account-grant-send'
import { grantReviewLaunches, REVIEW_AGENTS, reviewGrantIdFor } from './worker-review-grants'

const POLICY_SET_TIMEOUT_MS = 15_000

/** Ends a start's review tokens at the credential gateway at once, or in its store while the credential gateway is off. */
function revokeReviewGrants(runtime: OrcaRuntimeService, requestKey: string): void {
  const grantIds = REVIEW_AGENTS.map((agent) => reviewGrantIdFor(requestKey, agent))
  const gateway = getCredentialGateway()
  if (gateway) {
    grantIds.forEach((grantId) => gateway.tokens.revokeGrant(grantId))
  } else {
    deleteStoredGatewayLaunches(runtime.getOrchestrationDb(), { grantIds })
  }
}

/**
 * The owner's per-workspace review switch reaching a worker already running on a paired host
 * (§7.8): `choice` turns review on or changes its reviewers (grants for the rest of the run), null
 * turns it off. Opt-out ends the review tokens here first, so nothing runs on them even if the
 * host cannot be told; the host then drops its grants and cancels a review in progress.
 */
export async function setRemoteWorkerReviewPolicy(
  runtime: OrcaRuntimeService,
  dispatchId: string,
  choice: WorkerReviewChoice | null
): Promise<{ state: 'set' | 'cleared' }> {
  const db = runtime.getOrchestrationDb()
  const dispatch = getRemoteDispatch(db, dispatchId)
  const link = dispatch ? getOpenRemoteRunLink(db, dispatch.conversation_id) : undefined
  const placement = dispatch ? getRemotePlacement(db, dispatch.task_id) : undefined
  if (!dispatch || !link || placement?.dispatch_id !== dispatchId) {
    throw new OrchestrationError(
      'dispatch_not_found',
      `Worker Dispatch ${dispatchId} is not running on a paired server. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  const requestKey = placement.request_key
  revokeReviewGrants(runtime, requestKey)
  let review: WorkerReviewPolicyValue | null = null
  if (choice && choice.reviewers.length > 0) {
    const server = {
      name: await remoteServerName(runtime, link.environment_id),
      environmentId: link.environment_id,
      peerFingerprint: link.peer_fingerprint
    }
    const agents = REVIEW_AGENTS.filter((agent) =>
      choice.reviewers.some((reviewer) => reviewer.agent === agent)
    )
    const grants = await grantReviewLaunches({
      runtime,
      server,
      requestKey,
      reviewers: agents,
      gitScope: getCredentialGateway()?.tokens.gitScopeOfGrant(grantIdFor(requestKey)) ?? null,
      serverTakesGrants: true,
      send: (grant, timeoutMs) =>
        callRemoteOwnedServer(runtime, link, {
          method: 'orchestration.accountGrantPut',
          params: grant,
          timeoutMs,
          whileLink: ['open']
        })
    })
    if (grants.length === agents.length) {
      review = { reviewers: choice.reviewers.map((reviewer) => reviewer.id), grants }
    } else {
      // Half a review is none: the host is told review is off, as its old tokens already are.
      revokeReviewGrants(runtime, requestKey)
    }
  }
  await callRemoteOwnedServer(runtime, link, {
    method: 'orchestration.workerReviewPolicySet',
    params: { dispatchId, review },
    timeoutMs: POLICY_SET_TIMEOUT_MS,
    whileLink: ['open']
  })
  if (choice && choice.reviewers.length > 0 && !review) {
    throw new OrchestrationError(
      'invalid_argument',
      `The worker's host cannot run these reviewers on this computer's accounts now; its review is off.`,
      { effectsApplied: true }
    )
  }
  return { state: review ? 'set' : 'cleared' }
}
