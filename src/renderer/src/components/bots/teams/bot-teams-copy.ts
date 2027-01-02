import { translate } from '@/i18n/i18n'
import { BOT_SLACK_DESKTOP_ERRORS } from '#shared/connector-bot-slack-contract'
import type { Bot } from '#shared/bot-types'
import { hostSetupErrorMessage } from '@/lib/host-copy/bot-host-copy'

/** Where a company's Teams admin publishes, uploads and allows apps. */
export const TEAMS_ADMIN_APPS_URL = 'https://admin.teams.microsoft.com/policies/manage-apps'
export const TEAMS_URL = 'https://teams.microsoft.com/'

/** What to tell the owner for a Teams error code, the cloud's or the host's; `hostName` names a server. */
export function botTeamsErrorMessage(code: string, hostName: string | null): string {
  return (
    knownTeamsError(code, hostName) ??
    translate('bots.errors.generic', 'Something went wrong. Try again.')
  )
}

/** What a company waits for from the bot's owner, to the owner or to a teammate, who can only ask. */
export function teamsNeedsOwnerNote({ name, shareViewer }: Pick<Bot, 'name' | 'shareViewer'>): {
  short: string
  full: string
} {
  if (!shareViewer) {
    const text = translate(
      'bots.teams.owner.signIn',
      'Sign in to Microsoft once, so that {{name}} can answer.',
      { name }
    )
    return { short: text, full: text }
  }
  const owner = shareViewer.ownerName
  if (!owner) {
    const text = translate(
      'bots.teams.owner.unnamed',
      'The owner of this bot has to sign in to Microsoft once. Until then {{name}} can’t answer in Teams.',
      { name }
    )
    return { short: text, full: text }
  }
  return {
    short: translate('bots.teams.owner.hasTo', '{{owner}} has to sign in to Microsoft once.', {
      owner
    }),
    full: translate(
      'bots.teams.owner.ask',
      'Ask {{owner}} to sign in to Microsoft once. Until then {{name}} can’t answer in Teams.',
      { owner, name }
    )
  }
}

/** What an update can cost, said before the file is saved and once Teams shows the new name. */
export const teamsAddAgainNote = (name: string): string =>
  translate(
    'bots.teams.update.addAgain',
    'After the update, remove {{name}} from each team and add it again. Otherwise it may stop seeing earlier messages in threads.',
    { name }
  )

/** Who does what before the bot takes files, for the owner and in the message to the admin. */
export const teamsFilesUpdateNote = (name: string): string =>
  translate(
    'bots.teams.update.files',
    'To send {{name}} files in a direct message, an admin updates it in Teams first, then each person presses “Update now” in their chat with it.',
    { name }
  )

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
    case 'owner_sets_up':
      return translate(
        'bots.teams.errors.ownerSetsUp',
        'Only the owner of this bot can set it up in Teams for now.'
      )
    case 'owner_updates':
      return translate(
        'bots.teams.errors.ownerUpdates',
        'The owner of this bot has to update Orca first.'
      )
    case 'sign_in_replaced':
      return translate(
        'bots.teams.errors.signInReplaced',
        'Your sign-in ended because another one for a bot of this owner began. Try again in a few minutes.'
      )
    case 'sign_in_busy':
      return translate(
        'bots.teams.errors.signInBusy',
        'Somebody else is signing in on the computer of this bot’s owner. Try again in a few minutes.'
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
    case 'unknown_bot':
      return translate(
        'bots.teams.errors.unknownBot',
        'Orca Cloud doesn’t know this bot. Try again in a minute.'
      )
    case 'other_host':
      return translate(
        'bots.teams.errors.otherHost',
        'This bot belongs to another computer. Connect it there.'
      )
    default:
      return null
  }
}

/** Whether asking again can't help, so only Close is offered. */
export const isTeamsRefusalFinal = (code: string | undefined): boolean =>
  code === 'teams_off' ||
  code === 'teams_not_allowed' ||
  code === 'other_host' ||
  code === 'owner_sets_up' ||
  code === 'owner_updates'
