// The desktop's Slack row face and error words (BotSlackCard, bot-slack-copy), for the phone.
import type { Translate } from '../../i18n/mobile-i18n'
import { HOST_OFFLINE } from './bot-slack-operations'
import {
  BOT_SLACK_DESKTOP_ERRORS,
  BOT_SLACK_WORKSPACE_LIMIT,
  slackErrorParts,
  slackTeamState,
  type SlackErrorSource
} from '../../../../src/shared/connector-bot-slack-contract'
import { BOT_MAX_CONNECTOR_WORKSPACES } from '#shared/bot-types'
import {
  SLACK_APP_LIMIT,
  slackOrcaLimit,
  slackOrcaWorkspace
} from '../../../../src/shared/bots/slack-orca-setup'
import type { PhoneSlackView } from './use-phone-bot-slack'

type SlackRowFace = {
  /** The workspace's name once Slack says it. */
  workspace: string | null
  description: string
  /** A status the owner acts on, else null; `attention` when it waits on them. */
  status: { label: string; attention: boolean } | null
  /** The one thing to do next, if anything. */
  next: 'retry' | 'add' | 'finish' | 'update' | null
}

/** `detail`: Slack's own reason for a refusal. */
export function slackErrorMessage(
  failure: SlackErrorSource,
  hostName: string,
  t: Translate,
  detail?: string
): string {
  const { code, detail: reason } = slackErrorParts(failure, detail)
  switch (code) {
    case HOST_OFFLINE:
      return t('bots.items.write.offline', '{{host}} is offline.', { host: hostName })
    case 'signed_out':
      return t(
        'bots.host.errors.signedOut',
        'Sign {{host}} in to Orca Cloud to connect {{service}}.',
        {
          host: hostName,
          service: 'Slack'
        }
      )
    case 'account_changed':
      return t('bots.host.errors.accountChanged', '{{host}}’s Orca sign-in changed. Start again.', {
        host: hostName
      })
    case 'invalid_request':
      return t(
        'bots.slack.errors.notAToken',
        'That is not a configuration refresh token. It starts with xoxe-.'
      )
    case 'grant_expired':
      return t(
        'bots.slack.errors.grantExpired',
        'Slack no longer accepts this workspace’s token. Generate a new one and paste it.'
      )
    case 'rate_limited':
      return t('bots.slack.errors.rateLimited', 'Too many tries. Wait a minute, then try again.')
    case 'slack_unavailable':
      return t('bots.slack.errors.slackUnavailable', 'Slack did not answer. Try again.')
    case 'slack_refused':
      if (reason === SLACK_APP_LIMIT) {
        return t(
          'bots.slack.errors.appLimit',
          'This Slack workspace has reached its limit of apps. Make room by removing apps in Slack or upgrade the Slack plan, then try again.'
        )
      }
      if (slackOrcaLimit(reason)) {
        return t(
          'bots.slack.errors.orcaLimit',
          'Orca can’t add more bots to this Slack workspace right now. You can still connect only this one.'
        )
      }
      return reason
        ? t('bots.slack.errors.slackRefusedReason', 'Slack refused to set up the app: {{reason}}', {
            reason
          })
        : t('bots.slack.errors.slackRefused', 'Slack refused to set up the app.')
    case 'unknown_bot':
      return t(
        'bots.slack.errors.unknownBot',
        'Orca Cloud has not seen this bot yet. Try again in a minute.'
      )
    case 'wrong_workspace':
      return t(
        'bots.slack.errors.wrongWorkspace',
        'This bot’s Slack app is in another workspace. Remove it from Slack first.'
      )
    case BOT_SLACK_WORKSPACE_LIMIT:
      return t(
        'bots.slack.errors.workspaceLimit',
        'This bot has reached the limit of {{count}} Slack workspaces, including any where it isn’t installed yet. Remove it from one workspace at a time, trying again after each.',
        { count: BOT_MAX_CONNECTOR_WORKSPACES }
      )
    case 'not_installed':
      return t('bots.slack.errors.notInstalled', 'Add this bot to Slack first.')
    case 'cloud_unreachable':
      return t(
        'bots.slack.errors.unreachable',
        'Orca Cloud could not be reached. Check your connection and try again.'
      )
    default: {
      if (reason) {
        return reason
      }
      const generic = t('bots.errors.generic', 'Something went wrong. Try again.')
      return code && code !== BOT_SLACK_DESKTOP_ERRORS.failed ? `${generic} (${code})` : generic
    }
  }
}

export function slackRowFace(
  view: PhoneSlackView,
  teamId: string | undefined,
  hostName: string,
  t: Translate
): SlackRowFace {
  const notInstalled = {
    label: t('settings.bots.slackStatus.notInstalled', 'Not installed'),
    attention: true
  }
  if (view.status === 'loading') {
    return {
      workspace: null,
      description: t('bots.slack.setup.checking', 'Checking Slack…'),
      status: null,
      next: null
    }
  }
  if (view.status === 'failed' && view.error === 'signed_out') {
    return {
      workspace: null,
      description: t('bots.cloudSignIn.paused', 'Paused while signed out'),
      status: { label: t('bots.cloudSignIn.needsSignIn', 'Needs sign-in'), attention: false },
      next: null
    }
  }
  if (view.status === 'failed') {
    return {
      workspace: null,
      description: slackErrorMessage(view, hostName, t),
      status: { label: t('settings.bots.slackStatus.unknown', 'Can’t check'), attention: false },
      next: 'retry'
    }
  }
  const slack =
    teamId !== undefined && slackOrcaWorkspace(view.slack, teamId)
      ? { state: 'created' as const }
      : slackTeamState(view.slack, teamId)
  switch (slack.state) {
    case 'installed':
      return {
        workspace: slack.teamName ?? slack.teamId,
        description: t('bots.slack.connection.installedBy', 'Installed by {{installer}}', {
          installer: slack.installerName ?? slack.installerUserId
        }),
        status: slack.updateNeeded
          ? { label: t('settings.bots.slackStatus.updateNeeded', 'Update needed'), attention: true }
          : null,
        next: slack.updateNeeded ? 'update' : null
      }
    case 'created':
      return {
        workspace: null,
        description: t('bots.slack.connection.waiting', 'Waiting for the install in Slack.'),
        status: {
          label: t('settings.bots.slackStatus.waiting', 'Waiting for install'),
          attention: true
        },
        next: 'finish'
      }
    case 'not_created':
      return {
        workspace: null,
        description: t('bots.slack.connection.none', 'Not in Slack yet.'),
        status: notInstalled,
        next: 'add'
      }
    case 'uncertain':
    case 'grant_expired':
      return {
        workspace: null,
        description: t('bots.slack.connection.unfinished', 'Slack setup did not finish.'),
        status: notInstalled,
        next: 'finish'
      }
  }
}
