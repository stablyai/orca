// Each step of one run of "Add <bot> to Slack", as the setup hook tracks it and the dialog draws it.
import { BOT_MAX_CONNECTOR_WORKSPACES, botSlackApps, type Bot } from '#shared/bot-types'
import { readHostBots } from '@/lib/bot-catalog'
import { readBotSlack } from '@/lib/bots/connectors/bot-slack-state'
import {
  slackOffersOnly,
  slackOrcaStart,
  slackOrcaWorkspace,
  slackSetupTeamIds,
  type SlackAddingStep,
  type SlackAdminPress,
  type SlackAdminStep,
  type SlackOrcaStep
} from '#shared/bots/slack-orca-setup'
import { otherSlackTeams, slackRows } from '#shared/bots/connectors/bot-slack-setup-teams'
import {
  BOT_SLACK_WORKSPACE_LIMIT,
  slackTeamState,
  type BotSlackResult,
  type ConnectorBotSlackStateResponse
} from '#shared/connector-bot-slack-contract'
import type { SlackInstallLink } from './slack-install-link'
import { openedKey, openedSlackPages } from './slack-opened-pages'
import { slackApprovalOutcome } from './slack-setup-shown-step'
import { setupTeams, slackAppMadeIn } from './slack-setup-teams'

export type BotSlackSetupStep =
  | { kind: 'checking' }
  | { kind: 'pick'; teamIds: string[]; sharedAccountId?: string }
  | {
      kind: 'prepare'
      teamId: string
      update: boolean
      handOff?: boolean
      /** Orca is allowed there, yet Slack wants this bot approved by itself. */
      ownApproval?: true
    }
  /**
   * `teamId`: the workspace whose token lapsed. `mine`: that token is this desktop's own Orca
   * account's, from a hand-off; the new one is saved there and the hand-off runs again.
   * `unsure`: Slack refused, yet this account may never have saved a token there.
   */
  | {
      kind: 'token'
      reconnect: boolean
      error: string | null
      teamId?: string
      mine?: boolean
      unsure?: true
      /** Connect only this bot was chosen. */
      only?: true
    }
  /** `handOff`: this desktop's own Orca account creates the app. */
  | { kind: 'setting-up'; handOff?: boolean }
  | SlackAddingStep
  | SlackOrcaStep
  | SlackAdminStep
  /** A paired computer's bot: its app is made; Slack's page opens only on Approve in Slack. */
  | { kind: 'ready'; teamId: string; link: SlackInstallLink }
  /** `returnUrl`: where Slack's page sends the browser back, read at once on landing. */
  | {
      kind: 'waiting'
      teamId: string
      returnUrl: string | null
      link: SlackInstallLink | null
      copied: boolean
    }
  | { kind: 'expired'; teamId: string }
  /** Slack says a Slack user other than the token's approved the link. */
  | { kind: 'other-user'; teamId: string }
  | { kind: 'uncertain'; teamId: string }
  /** `teamId`: the workspace it is in, whose people the owner then picks. */
  /** `setupState`: the install link this flow installed with, so its identity pick applies at once. */
  | { kind: 'installed'; teamId: string; setupState?: string }
  /** `code` is the desktop error code, so a signed-out failure can offer Sign in; `local`: this
   *  computer's own account failed. `teamId`, `handOff`: the workspace and step a recovery resumes.
   *  `detail`: Slack's own reason for a refusal. */
  | {
      kind: 'failed'
      code: string
      local?: true
      teamId?: string
      handOff?: boolean
      detail?: string
      /** Orca's own limit, or Slack's on apps: connecting only this bot is offered. */
      limit?: { teamId: string; sharedAccountId?: string }
    }

/** One open of the dialog, compared by identity. */
export type SetupMount = {
  readonly openedAt: number
  readonly admission: AbortController
  started: boolean
}

/** How one setup is sent. */
export type SlackSetUpOptions = {
  sharedAccountId?: string
  only?: true
  unasked?: true
  /** The waiting step whose Continue in Slack was pressed: a paired computer's opens at once too. */
  orca?: SlackOrcaStep
  press?: SlackAdminPress
}

export async function initialSlackSetupStep(
  bot: Bot,
  state: ConnectorBotSlackStateResponse,
  teamId: string | undefined,
  resume: string | undefined,
  handOff: boolean | undefined,
  signal?: AbortSignal
): Promise<BotSlackSetupStep> {
  // Add a connector on a bot already in Slack means another workspace.
  if (resume === undefined && teamId === undefined && botSlackApps(bot).length > 0) {
    // Said before a workspace is picked or a token pasted; the host refuses it too.
    if (slackRows(bot).teamIds.length >= BOT_MAX_CONNECTOR_WORKSPACES) {
      return { kind: 'failed', code: BOT_SLACK_WORKSPACE_LIMIT }
    }
    const teamIds = slackSetupTeamIds(state, otherSlackTeams(readHostBots(bot.hostId), bot))
    return teamIds.length > 0
      ? { kind: 'pick', teamIds }
      : { kind: 'token', reconnect: false, error: null }
  }
  const target = resume ?? teamId
  const left = target === undefined ? null : slackOrcaStart(state, target)
  if (left) {
    return left
  }
  // Opened without a workspace, a setup left waiting in one is a choice, so another can start.
  const choose = target === undefined && slackOrcaWorkspace(state) !== null
  const slack = slackTeamState(state, target)
  if (slack.state === 'installed' && !slack.updateNeeded && !slack.updateAvailable) {
    return { kind: 'installed', teamId: slack.teamId }
  }
  const chooseWorkspace = async (): Promise<BotSlackSetupStep> => {
    const { teamIds: known, sharedAccountId } = await setupTeams(bot, signal)
    // These are guesses, even one alone: this bot may be meant for another workspace.
    const teamIds = slackSetupTeamIds(state, known)
    return teamIds.length > 0
      ? { kind: 'pick', teamIds, sharedAccountId }
      : { kind: 'token', reconnect: false, error: null }
  }
  if (choose) {
    return chooseWorkspace()
  }
  switch (slack.state) {
    case 'installed':
    case 'created': {
      const opened =
        resume === undefined ? openedSlackPages.get(openedKey(bot, slack.teamId)) : undefined
      if (opened) {
        return { kind: 'waiting', teamId: slack.teamId, ...opened, copied: false }
      }
      // Generic Connect Slack after removing local links: don't pin to a leftover cloud app.
      if (slack.state === 'created' && target === undefined) {
        return chooseWorkspace()
      }
      return {
        kind: 'prepare',
        teamId: slack.teamId,
        update: slack.state === 'installed',
        handOff: slack.state === 'created' ? handOff : undefined
      }
    }
    case 'uncertain':
      return { kind: 'uncertain', teamId: slack.teamId }
    case 'grant_expired':
      return { kind: 'token', reconnect: true, error: null, teamId: slack.teamId }
    case 'not_created':
      return target === undefined
        ? chooseWorkspace()
        : { kind: 'prepare', teamId: target, update: false, handOff }
  }
}

export function refusedSlackSetupStep(
  bot: Bot,
  teamId: string,
  sharedAccountId: string | undefined,
  only: true | undefined,
  result: Extract<BotSlackResult<unknown>, { ok: false }>
): BotSlackSetupStep {
  // Finished on another device meanwhile.
  if (slackApprovalOutcome(readBotSlack(bot), teamId).installed) {
    return { kind: 'installed', teamId }
  }
  if (result.error !== 'grant_expired') {
    return {
      kind: 'failed',
      code: result.error,
      // Rediscover a desktop workspace after a failure so it cannot become an unguarded retry.
      teamId: sharedAccountId ? undefined : teamId,
      detail: result.detail,
      ...(slackOffersOnly(result.detail) ? { limit: { teamId, sharedAccountId } } : {})
    }
  }
  // Other bots' workspaces may have no token saved under this account.
  const unsure = slackAppMadeIn(bot, teamId) ? {} : { unsure: true as const }
  return {
    kind: 'token',
    reconnect: true,
    error: null,
    teamId,
    ...unsure,
    ...(only ? { only } : {})
  }
}
