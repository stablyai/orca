import { RunLinkToken } from '../../../src/shared/cloud-bots/cloud-bots-conversation-wire'
import type { CloudBotsGatewayFailure } from '../../../src/shared/cloud-bots-gateway/cloud-bots-gateway-client'
import type { Translate } from '../i18n/mobile-i18n'
import { failureMessage, failureState } from './cloud-bots-display'

// A cloud-bot run link opened on the phone: Slack's signed-out `/cb/<token>` page hands the token to
// Orca as `orca://cloud-bots/link?t=<token>` (DESIGN 4.2), which lands on app/cloud-bots/link. The
// token names nothing by itself; it resolves through GET /v1/cloud-bots/links/:token, which checks
// `inspect` on the run's bot like every other read.

/** The link's token, or null for a missing, repeated or malformed `t`. */
export function runLinkTokenOf(param: string | string[] | undefined): string | null {
  return typeof param === 'string' && RunLinkToken.safeParse(param).success ? param : null
}

/** Refusals that must read exactly like an unknown link: another team's link, a revoked one, a
 *  run this person may not inspect, cloud bots off for the team (the gateway's 404). */
function readsAsUnknown(failure: CloudBotsGatewayFailure): boolean {
  return (
    failure.status === 403 ||
    failure.status === 404 ||
    failure.code === 'not_found' ||
    failure.code === 'capability_required' ||
    failure.code === 'forbidden' ||
    failure.code === 'not_member' ||
    failure.code === 'invalid_params'
  )
}

export type RunLinkState =
  | { kind: 'loading' }
  | { kind: 'not_connected' }
  | { kind: 'unknown' }
  | { kind: 'failed'; failure: CloudBotsGatewayFailure | null }

/** What the link screen says while it isn't opening a run. */
export function runLinkLine(state: RunLinkState, t: Translate): string {
  switch (state.kind) {
    case 'loading':
      return t('cloudBots.link.opening', 'Opening the run…')
    case 'not_connected':
      return t('cloudBots.link.notConnected', 'Connect this phone to Orca Cloud to open this run.')
    case 'unknown':
      return failureMessage('not_found', t)
    case 'failed':
      return state.failure && readsAsUnknown(state.failure)
        ? failureMessage('not_found', t)
        : failureMessage(failureState(state.failure), t)
  }
}
