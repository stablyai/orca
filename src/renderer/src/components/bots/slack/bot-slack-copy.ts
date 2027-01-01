import { translate } from '@/i18n/i18n'
import { BOT_MAX_CONNECTOR_WORKSPACES, type Bot } from '#shared/bot-types'
import {
  BOT_SLACK_DESKTOP_ERRORS,
  BOT_SLACK_WORKSPACE_LIMIT,
  slackErrorParts,
  type SlackErrorSource
} from '#shared/connector-bot-slack-contract'
import { SLACK_APP_LIMIT, slackOrcaLimit } from '#shared/bots/slack-orca-setup'
import { HOW_TO_ASK_ESCAPED } from '../connectors/BotHowToAsk'
import { hostSetupErrorMessage } from '@/lib/host-copy/bot-host-copy'

/** What to tell the owner for a Slack error code, failed result, or failed step; `hostName` names a
 *  server, `detail` is Slack's own reason for a refusal. */
export function botSlackErrorMessage(
  failure: SlackErrorSource,
  hostName: string | null,
  detail?: string
): string {
  const { code, detail: reason } = slackErrorParts(failure, detail)
  const onHost = hostSetupErrorMessage(code, 'Slack', hostName)
  if (onHost) {
    return onHost
  }
  switch (code) {
    case 'invalid_request':
      return translate(
        'bots.slack.errors.notAToken',
        'That is not a configuration refresh token. It starts with xoxe-.'
      )
    case 'grant_expired':
      return translate(
        'bots.slack.errors.grantExpired',
        'Slack no longer accepts this workspace’s token. Generate a new one and paste it.'
      )
    case 'rate_limited':
      return translate(
        'bots.slack.errors.rateLimited',
        'Too many tries. Wait a minute, then try again.'
      )
    case 'slack_unavailable':
      return translate('bots.slack.errors.slackUnavailable', 'Slack did not answer. Try again.')
    case 'slack_refused':
      if (reason === SLACK_APP_LIMIT) {
        return translate(
          'bots.slack.errors.appLimit',
          'This Slack workspace has reached its limit of apps. Make room by removing apps in Slack or upgrade the Slack plan, then try again.'
        )
      }
      if (slackOrcaLimit(reason)) {
        return translate(
          'bots.slack.errors.orcaLimit',
          'Orca can’t add more bots to this Slack workspace right now. You can still connect only this one.'
        )
      }
      return reason
        ? translate(
            'bots.slack.errors.slackRefusedReason',
            'Slack refused to set up the app: {{reason}}',
            { reason }
          )
        : translate('bots.slack.errors.slackRefused', 'Slack refused to set up the app.')
    case 'unknown_bot':
      return translate(
        'bots.slack.errors.unknownBot',
        'Orca Cloud has not seen this bot yet. Try again in a minute.'
      )
    case 'wrong_workspace':
      return translate(
        'bots.slack.errors.wrongWorkspace',
        'This bot’s Slack app is in another workspace. Remove it from Slack first.'
      )
    case BOT_SLACK_WORKSPACE_LIMIT:
      return translate(
        'bots.slack.errors.workspaceLimit',
        'This bot has reached the limit of {{count}} Slack workspaces, including any where it isn’t installed yet. Remove it from one workspace at a time, trying again after each.',
        { count: BOT_MAX_CONNECTOR_WORKSPACES }
      )
    case 'handoff_expired':
      return translate(
        'bots.slack.errors.handOffExpired',
        'That hand-off expired or was already used. Try again.'
      )
    case 'not_installed':
      return translate('bots.slack.errors.notInstalled', 'Add this bot to Slack first.')
    case 'signed_out':
      return translate('bots.slack.errors.signedOut', 'Sign in to Orca Cloud to connect Slack.')
    case 'cloud_unreachable':
      return translate(
        'bots.slack.errors.unreachable',
        'Orca Cloud could not be reached. Check your connection and try again.'
      )
    default: {
      if (reason) {
        return reason
      }
      const generic = translate('bots.errors.generic', 'Something went wrong. Try again.')
      return code && code !== BOT_SLACK_DESKTOP_ERRORS.failed ? `${generic} (${code})` : generic
    }
  }
}

/** "How to ask" in Slack; render it with BotHowToAsk. */
export function slackHowToAsk(bot: Pick<Bot, 'name'>): string {
  return translate(
    'bots.slack.howToAsk',
    'Mention <code>@{{name}}</code> in a channel, or send it a direct message.',
    { name: bot.name, ...HOW_TO_ASK_ESCAPED }
  )
}
