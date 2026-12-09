import { botShareScopedView } from '../../../bots/team-share/bot-share-scoped-view'
import { viewedAnswer } from '../../../bots/team-share/bot-share-connector-views'
import { SHARE_BY_BOT } from '../../../../shared/bots/bot-share-rpc-methods'
// `bots.slack.*`: a bot's Slack app and the account's Slack config grants, as this host's own Orca
// account, for whichever of its clients asks (its own window, a paired desktop or the web client).
import {
  BOT_SLACK_DESKTOP_ERRORS,
  type BotSlackResult
} from '../../../../shared/connector-bot-slack-contract'
import {
  BOT_SLACK_SET_UP_APP_FOR_ACCOUNT_METHOD,
  BotSlackBot,
  BotSlackGrant,
  BotSlackMembers,
  BotSlackPostAs,
  BotSlackSetUp,
  BotSlackSetUpForAccount,
  BotSlackTeam
} from '../../../../shared/rpc-contract/bots-connector-setup-params'
import {
  withBotsCloudClient,
  type BotsCloudClient
} from '../../../connector-cloud/bots-cloud-client'
import {
  botSlackApps,
  type Bot,
  type BotSlackApp,
  type BotSlackLink
} from '../../../../shared/bot-types'
import { connectorSessionMatches } from '../../../connector-cloud/connector-transport'
import { UNREADABLE_ANSWER } from '../../../connector-cloud/connector-cloud-request'
import { CONNECT_ACCOUNT_CHANGED } from '../../../../shared/connectors/connector-cloud-contract'
import { CONNECTOR_CLOUD_MENTIONED_FEATURE } from '../../../../shared/connector-cloud-features'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { defineMethod, type RpcContext } from '../core'

function nextSlackApps(bot: Pick<Bot, 'slack' | 'slackApps'>, set: BotSlackApp): BotSlackApp[] {
  const apps = botSlackApps(bot)
  return apps.some((app) => app.teamId === set.teamId)
    ? apps.map((app) => (app.teamId === set.teamId ? { ...app, ...set } : app))
    : [...apps, set]
}

/** Runs `run` with this host's cloud client, as the host's own Orca account. */
export function withHostCloudClient<T>(
  context: RpcContext,
  run: (client: BotsCloudClient) => Promise<BotSlackResult<T>>
): Promise<BotSlackResult<T>> {
  context.runtime.bots.assertEnabled()
  return withBotsCloudClient(context.runtime.getConnectorCloud(), run)
}

type SlackRecordChange =
  | { set: BotSlackApp }
  | {
      remove: string | undefined
      expected: readonly BotSlackLink[]
      account: string | null
      accountChanged: () => boolean
    }

async function recordSlack(
  runtime: Pick<OrcaRuntimeService, 'bots'>,
  botId: string,
  change: SlackRecordChange
): Promise<BotSlackResult<undefined>> {
  let error: string | undefined
  try {
    await runtime.bots.update(botId, (bot) => {
      if ('remove' in change) {
        if (change.accountChanged()) {
          error = CONNECT_ACCOUNT_CHANGED
          return null
        }
        const apps = botSlackApps(bot)
        const next = apps.filter((app) => {
          if (change.remove !== undefined && app.teamId !== change.remove) {
            return true
          }
          const inSnapshot = change.expected.some(
            (saved) =>
              saved.teamId === app.teamId &&
              saved.appId === app.appId &&
              (saved.ownerUserId ?? change.account) === (app.ownerUserId ?? change.account)
          )
          if (!inSnapshot) {
            error = BOT_SLACK_DESKTOP_ERRORS.failed
          }
          return !inSnapshot
        })
        return next.length === apps.length ? null : { slackApps: next }
      }
      return { slackApps: nextSlackApps(bot, change.set) }
    })
  } catch (cause) {
    if (!(cause instanceof Error && cause.message === 'bot_not_found')) {
      console.error('Failed to record the bot’s Slack app:', cause)
      error = BOT_SLACK_DESKTOP_ERRORS.failed
    }
  }
  return error === undefined ? { ok: true, value: undefined } : { ok: false, error }
}

async function setUpSlackApp(
  context: RpcContext,
  botId: string,
  teamId: string,
  expectedAccountId?: string
) {
  const { runtime } = context
  const cloud = runtime.getConnectorCloud()
  const accountChanged = { ok: false as const, error: CONNECT_ACCOUNT_CHANGED }
  const rejected = { ...UNREADABLE_ANSWER, ...accountChanged }
  if (
    expectedAccountId !== undefined &&
    !connectorSessionMatches(expectedAccountId, cloud?.knownAccount())
  ) {
    return accountChanged
  }
  const setUp = async () => {
    // The account can change while the host says hello, or while Slack prepares the app.
    const account = cloud?.signedInAccount() ?? null
    if (expectedAccountId !== undefined && !connectorSessionMatches(expectedAccountId, account)) {
      return accountChanged
    }
    const result = await withHostCloudClient(context, (client) =>
      client.setUpSlackApp(
        botId,
        teamId,
        expectedAccountId === undefined
          ? undefined
          : () =>
              connectorSessionMatches(expectedAccountId, cloud?.signedInAccount())
                ? undefined
                : rejected
      )
    )
    if (result.ok) {
      const current = cloud?.signedInAccount() ?? null
      if (
        current !== account ||
        (expectedAccountId !== undefined && !connectorSessionMatches(expectedAccountId, current))
      ) {
        return accountChanged
      }
      await recordSlack(runtime, botId, { set: { appId: result.value.appId, teamId } })
    }
    return result
  }
  // A bot with no connector yet is known to the cloud only once this host says hello.
  return cloud
    ? cloud.withConnection(setUp, { temporary: expectedAccountId !== undefined })
    : setUp()
}

// `accounts-admin`: these hold the host's integration credentials (rpc-method-permission.ts).
export const BOT_SLACK_METHODS = [
  defineMethod({
    name: 'bots.slack.saveGrant',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotSlackGrant,
    handler: async ({ refreshToken }, context) =>
      withHostCloudClient(context, (client) => client.saveSlackGrant(refreshToken))
  }),
  defineMethod({
    name: 'bots.slack.forgetGrant',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotSlackTeam,
    handler: async ({ teamId }, context) =>
      withHostCloudClient(context, (client) => client.forgetSlackGrant(teamId))
  }),
  defineMethod({
    name: 'bots.slack.state',
    permission: 'accounts-admin',
    share: SHARE_BY_BOT,
    params: BotSlackBot,
    handler: async ({ botId, teamId }, context) => {
      const result = await withHostCloudClient(context, (client) =>
        client.slackState(botId, teamId)
      )
      const features = context.runtime.getConnectorCloud()?.cloudFeatures()
      const slackThreadRepliesSupported = features?.has(CONNECTOR_CLOUD_MENTIONED_FEATURE) === true
      return viewedAnswer(
        result.ok
          ? { ok: true as const, value: { ...result.value, slackThreadRepliesSupported } }
          : result,
        botShareScopedView(context)?.['bots.slack.state']
      )
    }
  }),
  defineMethod({
    name: 'bots.slack.setUpApp',
    permission: 'accounts-admin',
    share: SHARE_BY_BOT,
    params: BotSlackSetUp,
    handler: ({ botId, teamId }, context) => setUpSlackApp(context, botId, teamId)
  }),
  // A separate method makes an older host refuse instead of dropping the account constraint.
  defineMethod({
    name: BOT_SLACK_SET_UP_APP_FOR_ACCOUNT_METHOD,
    permission: 'accounts-admin',
    share: SHARE_BY_BOT,
    params: BotSlackSetUpForAccount,
    handler: ({ botId, teamId, expectedAccountId }, context) =>
      setUpSlackApp(context, botId, teamId, expectedAccountId)
  }),
  // Another signed-in Orca account (a paired desktop's own) creates the app with its grant; the code
  // is spent only by that desktop's own cloud session, never through any runtime's RPC.
  defineMethod({
    name: 'bots.slack.handOff',
    permission: 'accounts-admin',
    share: SHARE_BY_BOT,
    params: BotSlackSetUp,
    handler: async ({ botId, teamId }, context) => {
      const cloud = context.runtime.getConnectorCloud()
      const handOff = () =>
        withHostCloudClient(context, (client) => client.handOffSlackApp(botId, teamId))
      return cloud ? cloud.withConnection(handOff) : handOff()
    }
  }),
  // After a hand-off: the app is recorded as the cloud reads it for this host, not as the client says.
  defineMethod({
    name: 'bots.slack.adoptApp',
    permission: 'accounts-admin',
    share: SHARE_BY_BOT,
    params: BotSlackSetUp,
    handler: async ({ botId, teamId }, context) => {
      const state = await withHostCloudClient(context, (client) => client.slackState(botId, teamId))
      if (!state.ok) {
        return state
      }
      if (
        (state.value.state !== 'created' && state.value.state !== 'installed') ||
        state.value.teamId !== teamId
      ) {
        return { ok: false as const, error: BOT_SLACK_DESKTOP_ERRORS.failed }
      }
      await recordSlack(context.runtime, botId, { set: { appId: state.value.appId, teamId } })
      return { ok: true as const, value: undefined }
    }
  }),
  defineMethod({
    name: 'bots.slack.remove',
    permission: 'accounts-admin',
    share: SHARE_BY_BOT,
    params: BotSlackBot,
    handler: async ({ botId, teamId }, context) => {
      const cloud = context.runtime.getConnectorCloud()
      const account = cloud?.knownAccount() ?? null
      const accountChanged = (): boolean => (cloud?.knownAccount() ?? null) !== account
      const bot = context.runtime.bots.list().find((saved) => saved.id === botId)
      const expected = bot ? botSlackApps(bot) : []
      const removed = await withHostCloudClient(context, async (client) => {
        if (teamId !== undefined && cloud?.cloudFeatures()?.has('slack.teams') !== true) {
          const state = await client.slackState(botId, teamId)
          if (!state.ok) {
            return state
          }
          // An older service ignores the workspace selector; never remove its other workspace.
          if (state.value.state === 'not_created' || state.value.teamId !== teamId) {
            return { ok: true as const, value: undefined }
          }
        }
        if (accountChanged()) {
          return { ok: false as const, error: CONNECT_ACCOUNT_CHANGED }
        }
        return client.removeSlackApp(botId, teamId)
      })
      if (accountChanged()) {
        return { ok: false as const, error: CONNECT_ACCOUNT_CHANGED }
      }
      // Older services can refuse removal when the app or its install is already gone.
      if (
        removed.ok ||
        [
          'not_installed',
          'app_not_found',
          'invalid_app_id',
          'token_revoked',
          'account_inactive'
        ].includes(removed.error)
      ) {
        return recordSlack(context.runtime, botId, {
          remove: teamId,
          expected,
          account,
          accountChanged
        })
      }
      return removed
    }
  }),
  // What messages typed at the bot's computer post as in Slack: at once for the after-install pick,
  // else an install link whoever set the bot up approves.
  defineMethod({
    name: 'bots.slack.setPostAs',
    permission: 'accounts-admin',
    share: SHARE_BY_BOT,
    params: BotSlackPostAs,
    handler: async ({ botId, ...request }, context) =>
      withHostCloudClient(context, (client) => client.setSlackPostAs(botId, { v: 1, ...request }))
  }),
  defineMethod({
    name: 'bots.slack.members',
    permission: 'accounts-admin',
    share: SHARE_BY_BOT,
    params: BotSlackMembers,
    handler: async ({ botId, query, teamId }, context) =>
      withHostCloudClient(context, (client) => client.slackMembers(botId, query, teamId))
  })
]
