import { createHash } from 'node:crypto'
import type { WorkerAccountAgent } from '../../../../shared/orchestration/worker-accounts/worker-account-grant'
import { grantIdFor } from './worker-account-grant-send'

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
