// What the desktop tells the owner when the host didn't save their answer to an access request.
// The host's codes (bot-access-host.ts) sit beside the cloud's; anything unrecognized stays generic.
import type { ConnectorAccessRequest } from '../../../shared/connector-bot-access-contract'
import { BOT_SLACK_DESKTOP_ERRORS } from '../../../shared/connector-bot-slack-contract'
import { BOT_ACCESS_COPY } from '../../../shared/bots/bot-access-copy'
import { botPersonName } from '@/components/bots/bot-person-suffixes'
import type { BotAccessDecideHost } from '@/components/bots/use-bot-access-place'

type Translate = (key: string, fallback: string, values?: Record<string, string | number>) => string

/** The host's decide codes this message tells apart; the renderer can't import the host's table. */
export const BOT_ACCESS_DECIDE_ERRORS = {
  expired: 'expired',
  full: 'full',
  grantedNotAdded: 'granted_not_added',
  signedOut: BOT_SLACK_DESKTOP_ERRORS.signedOut
} as const

/**
 * The toast for a failed answer, or null for an expired request, which is closed anyway.
 * `host` tells this computer apart from a remote host whose name may or may not be known.
 */
export function accessDecideFailureMessage(
  request: ConnectorAccessRequest,
  error: string,
  host: BotAccessDecideHost,
  t: Translate
): string | null {
  switch (error) {
    case BOT_ACCESS_DECIDE_ERRORS.expired:
      return null
    // Nothing was given: the list filled before the cloud was asked.
    case BOT_ACCESS_DECIDE_ERRORS.full:
      return t('bots.accessRequest.full', BOT_ACCESS_COPY.full, {
        person: botPersonName(t, request.requester)
      })
    // The cloud recorded the grant but the person isn't on the list; a full list can keep it so.
    case BOT_ACCESS_DECIDE_ERRORS.grantedNotAdded:
      return t('bots.accessRequest.grantedNotAdded', BOT_ACCESS_COPY.grantedNotAdded, {
        person: botPersonName(t, request.requester)
      })
    // Nothing was saved: the bot's computer isn't signed in to Orca Cloud.
    case BOT_ACCESS_DECIDE_ERRORS.signedOut:
      if (host.kind === 'this-computer') {
        return t('bots.accessRequest.signInToAnswerHere', BOT_ACCESS_COPY.signInToAnswerHere)
      }
      return host.name
        ? t('bots.accessRequest.signInToAnswer', BOT_ACCESS_COPY.signInToAnswer, {
            computer: host.name
          })
        : t('bots.accessRequest.signInToAnswerUnnamed', BOT_ACCESS_COPY.signInToAnswerUnnamed)
    default:
      return t('bots.accessRequest.decideFailed', BOT_ACCESS_COPY.decideFailed)
  }
}
