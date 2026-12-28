import { translate } from '@/i18n/i18n'
import { BOT_SLACK_DESKTOP_ERRORS } from '#shared/connector-bot-slack-contract'
import { hostSetupErrorMessage } from '@/lib/host-copy/bot-host-copy'

/** What to tell the owner for a Teams error code, the cloud's or the host's; `hostName` names a server. */
export function botTeamsErrorMessage(code: string, hostName: string | null): string {
  return (
    knownTeamsError(code, hostName) ??
    translate('bots.errors.generic', 'Something went wrong. Try again.')
  )
}

/** Whether a sign-in ended for a reason signing in again can't help with. */
export const isTeamsHostError = (code: string, hostName: string | null): boolean =>
  code === BOT_SLACK_DESKTOP_ERRORS.failed || knownTeamsError(code, hostName) !== null

function knownTeamsError(code: string, hostName: string | null): string | null {
  const onHost = hostSetupErrorMessage(code, 'Microsoft Teams', hostName)
  if (onHost) {
    return onHost
  }
  switch (code) {
    case 'teams_off':
    case 'teams_not_allowed':
      return translate(
        'bots.teams.errors.off',
        'Microsoft Teams isn’t available for this Orca account.'
      )
    case 'rate_limited':
      return translate(
        'bots.teams.errors.rateLimited',
        'Too many tries. Wait a minute, then try again.'
      )
    case 'unanswered':
      return translate('bots.teams.errors.unanswered', 'Microsoft didn’t answer. Try again.')
    case 'signed_out':
      return translate(
        'bots.teams.errors.signedOut',
        'Sign in to Orca Cloud to connect Microsoft Teams.'
      )
    case 'cloud_unreachable':
      return translate(
        'bots.teams.errors.unreachable',
        'Orca Cloud could not be reached. Check your connection and try again.'
      )
    default:
      return null
  }
}
