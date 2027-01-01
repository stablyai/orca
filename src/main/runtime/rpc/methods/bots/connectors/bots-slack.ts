import { botShareScopedView } from '../../../../../bots/team-share/bot-share-scoped-view'
import {
  botShareScopeOf,
  endSignInWithAccess
} from '../../../../../bots/team-share/bot-share-chats'
import { teamSharingOn } from '../../../../../bots/team-share/team-sharing-switch'
import { viewedAnswer } from '../../../../../bots/team-share/bot-share-connector-views'
import { SHARE_BY_BOT } from '#shared/bots/sharing/bot-share-rpc-methods'
// `bots.slack.*`: a bot's Slack app and the account's Slack config grants, as this host's own Orca
// account, for whichever of its clients asks (its own window, a paired desktop or the web client).
import {
  BOT_SLACK_DESKTOP_ERRORS,
  BOT_SLACK_WORKSPACE_LIMIT,
  slackTeamState,
  type BotSlackResult,
  type ConnectorBotSlackState
} from '#shared/connector-bot-slack-contract'
import type { ConnectorLink } from '#shared/connectors/connector-links-contract'
import {
  BOT_SLACK_SET_UP_APP_FOR_ACCOUNT_METHOD,
  BotSlackBot,
  BotSlackGrant,
  BotSlackMembers,
  BotSlackPostAs,
  BotSlackSetUp,
  BotSlackSetUpForAccount,
  BotSlackTeam
} from '#shared/rpc-contract/bots-connector-setup-params'
import {
  withBotsCloudClient,
  type BotsCloudClient
} from '../../../../../connector-cloud/bots-cloud-client'
import { botSlackApps } from '#shared/bot-types'
import type { ConnectorCloud } from '../../../../../connector-cloud/connector-cloud'
import { connectorSessionMatches } from '../../../../../connector-cloud/connector-transport'
import { UNREADABLE_ANSWER } from '../../../../../connector-cloud/connector-cloud-request'
import { CONNECT_ACCOUNT_CHANGED } from '#shared/connectors/connector-cloud-contract'
import { defineMethod, type RpcContext } from '../../../core'
import { pastSlackLimit, recordAddedSlack, recordSlack } from './slack-record'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { MEMBER_SCOPED } from '../../../callers/rpc-method-callers'

/** Never whoever installed the app, or whose token the workspace holds: either may be a teammate. */
function withOwner<T extends ConnectorBotSlackState>(slack: T, links: readonly ConnectorLink[]): T {
  if (slack.state !== 'installed') {
    return slack
  }
  const [link, other] = links.filter(
    ({ source, workspaceId }) => source === 'slack' && workspaceId === slack.teamId
  )
  // Links carry no picture; the poster's is the owner's only with the same Slack id.
  const avatarUrl = slack.poster?.userId === link?.userId ? slack.poster?.avatarUrl : undefined
  return {
    ...slack,
    owner: link && !other ? { userId: link.userId, name: link.name, avatarUrl } : undefined,
    // With sharing off the sign-in is refused here, so nobody is asked for it.
    needsOwner: teamSharingOn() ? slack.needsOwner : undefined
  }
}

/** Runs `run` with this host's cloud client, as the host's own Orca account. */
export function withHostCloudClient<T>(
  context: RpcContext,
  run: (client: BotsCloudClient) => Promise<BotSlackResult<T>>
): Promise<BotSlackResult<T>> {
  context.runtime.parts.bots.records.assertEnabled()
  const cloud = context.runtime.parts.bots.getConnectorCloud()
  // Every window and phone hears of a change made through this host's cloud, not only who asked.
  const telling: Pick<ConnectorCloud, 'call'> | null = cloud && {
    call: (path, body, schema, options) => {
      const answer = cloud.call(path, body, schema, options)
      return options?.method === 'GET'
        ? answer
        : answer.finally(() => context.runtime.parts.bots.notifyConnectorStatusChanged())
    }
  }
  return withBotsCloudClient(telling, run)
}

async function setUpSlackApp(
  context: RpcContext,
  { botId, teamId, viaOrca, adminRequest }: BotSlackSetUp,
  expectedAccountId?: string
) {
  const { runtime } = context
  // Before Slack makes an app that would then be left behind.
  if (pastSlackLimit(runtime, botId, teamId)) {
    return { ok: false as const, error: BOT_SLACK_WORKSPACE_LIMIT }
  }
  // The owner's approval of Orca adds bots only for the owner: a teammate gets the bot's own link.
  const mayUseOrca = viaOrca === true && botShareScopeOf(context) === null
  const cloud = runtime.parts.bots.getConnectorCloud()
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
        mayUseOrca ? { viaOrca: true, adminRequest } : undefined,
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
      const { value } = result
      const accountSwitched = () => (cloud?.signedInAccount() ?? null) !== account
      if ('appId' in value) {
        await recordSlack(runtime, botId, { set: { appId: value.appId, teamId } })
      } else if (value.state === 'allow' || value.state === 'adding') {
        // 'busy' started nothing, so nothing waits yet.
        await recordSlack(runtime, botId, {
          pending: teamId,
          accountChanged: accountSwitched
        })
      } else if (value.state === 'installed') {
        await recordSlack(runtime, botId, { restored: teamId, accountChanged: accountSwitched })
      }
    }
    return result
  }
  // A bot with no connector yet is known to the cloud only once this host says hello.
  return cloud
    ? cloud.withConnection(setUp, { temporary: expectedAccountId !== undefined })
    : setUp()
}

// `accounts-admin`: these hold the host's integration credentials (rpc-method-permission.ts).
const HAND_OFF_LIFE_MS = 5 * 60_000
/** By bot and Slack team: ending an older code must not end somebody's newer one. */
const newestHandOff = new Map<string, symbol>()
const handOffTurns = new Map<string, Promise<unknown>>()

/** One at a time for a link, so the last one asked for is the newest the cloud made. */
function inHandOffTurn<T>(link: string, run: () => Promise<T>): Promise<T> {
  const turn = (handOffTurns.get(link) ?? Promise.resolve()).then(run, run)
  handOffTurns.set(link, turn)
  return turn
}

export const BOT_SLACK_METHODS = [
  defineMethod({
    name: 'bots.slack.saveGrant',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'accountWide' },
    params: BotSlackGrant,
    handler: async (
      { refreshToken },
      context
    ): Promise<RpcResultByMethod['bots.slack.saveGrant']> =>
      withHostCloudClient(context, (client) => client.saveSlackGrant(refreshToken))
  }),
  defineMethod({
    name: 'bots.slack.forgetGrant',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'accountWide' },
    params: BotSlackTeam,
    handler: async ({ teamId }, context): Promise<RpcResultByMethod['bots.slack.forgetGrant']> => {
      const cloud = context.runtime.parts.bots.getConnectorCloud()
      const account = cloud?.knownAccount() ?? null
      const accountChanged = (): boolean => (cloud?.knownAccount() ?? null) !== account
      const affected = context.runtime.parts.bots.records
        .list()
        .map((bot) => ({ botId: bot.id, expected: botSlackApps(bot), pending: bot.slackPending }))
        .filter(
          ({ expected, pending }) =>
            pending === teamId || expected.some((app) => app.teamId === teamId)
        )
      const forgotten = await withHostCloudClient(context, (client) =>
        client.forgetSlackGrant(teamId)
      )
      if (!forgotten.ok || accountChanged()) {
        return forgotten
      }
      // Bots already installed stay in Slack; drop local links for uninstalled or deleted apps.
      const cleanups = await Promise.all(
        affected.map(async ({ botId, expected }) => {
          const state = await withHostCloudClient(context, (client) =>
            client.slackState(botId, teamId)
          )
          if (accountChanged()) {
            return { ok: true as const, value: undefined }
          }
          if (!state.ok) {
            return state
          }
          if (slackTeamState(state.value, teamId).state !== 'installed') {
            return recordSlack(context.runtime, botId, {
              remove: teamId,
              expected,
              account,
              accountChanged
            })
          }
          return { ok: true as const, value: undefined }
        })
      )
      return cleanups.find((result) => !result.ok) ?? forgotten
    }
  }),
  defineMethod({
    name: 'bots.slack.state',
    permission: 'accounts-admin',
    share: SHARE_BY_BOT,
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: BotSlackBot,
    handler: async ({ botId, teamId }, context): Promise<RpcResultByMethod['bots.slack.state']> => {
      const cloud = context.runtime.parts.bots.getConnectorCloud()
      const account = cloud?.knownAccount() ?? null
      const accountChanged = (): boolean => (cloud?.knownAccount() ?? null) !== account
      const before = context.runtime.parts.bots.records.list().find((bot) => bot.id === botId)
      const state = await withHostCloudClient(context, async (client) => {
        const [answer, linked] = await Promise.all([
          client.slackState(botId, teamId),
          client.links.list()
        ])
        if (!answer.ok) {
          return answer
        }
        // Read beside it: after a switch they may be another account's.
        const links = linked.ok && !accountChanged() ? linked.value.links : []
        const teams = answer.value.teams?.map((team) => withOwner(team, links))
        return { ok: true, value: { ...withOwner(answer.value, links), teams } }
      })
      await recordAddedSlack(context.runtime, before, state, accountChanged)
      return viewedAnswer(state, botShareScopedView(context)?.['bots.slack.state'])
    }
  }),
  defineMethod({
    name: 'bots.slack.setUpApp',
    permission: 'accounts-admin',
    share: SHARE_BY_BOT,
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotSlackSetUp,
    handler: (params, context): Promise<RpcResultByMethod['bots.slack.setUpApp']> =>
      setUpSlackApp(context, params)
  }),
  // A separate method makes an older host refuse instead of dropping the account constraint.
  defineMethod({
    name: BOT_SLACK_SET_UP_APP_FOR_ACCOUNT_METHOD,
    permission: 'accounts-admin',
    share: SHARE_BY_BOT,
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotSlackSetUpForAccount,
    handler: (
      { expectedAccountId, ...params },
      context
    ): Promise<RpcResultByMethod[typeof BOT_SLACK_SET_UP_APP_FOR_ACCOUNT_METHOD]> =>
      setUpSlackApp(context, params, expectedAccountId)
  }),
  // Another signed-in Orca account (a paired desktop's own) creates the app with its grant; the code
  // is spent only by that desktop's own cloud session, never through any runtime's RPC.
  defineMethod({
    name: 'bots.slack.handOff',
    permission: 'accounts-admin',
    share: SHARE_BY_BOT,
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotSlackSetUp,
    handler: async (
      { botId, teamId },
      context
    ): Promise<RpcResultByMethod['bots.slack.handOff']> => {
      if (pastSlackLimit(context.runtime, botId, teamId)) {
        return { ok: false, error: BOT_SLACK_WORKSPACE_LIMIT }
      }
      const cloud = context.runtime.parts.bots.getConnectorCloud()
      const link = `${botId} ${teamId}`
      const code = Symbol(link)
      const handOff = () =>
        withHostCloudClient(context, (client) => client.handOffSlackApp(botId, teamId))
      const answer = await inHandOffTurn(link, async () => {
        const made = await (cloud ? cloud.withConnection(handOff) : handOff())
        if (made.ok) {
          newestHandOff.set(link, code)
        }
        return made
      })
      if (answer.ok) {
        // Counted from its receipt: a wall clock can jump, or differ from the cloud's.
        const until = performance.now() + HAND_OFF_LIFE_MS
        const isOpen = () => newestHandOff.get(link) === code && performance.now() < until
        // The cloud takes only the newest code, so one more, given to nobody, ends this one.
        endSignInWithAccess(context, {
          isOpen,
          end: () => inHandOffTurn(link, async () => (isOpen() ? handOff() : undefined))
        })
      }
      return answer
    }
  }),
  // After a hand-off: the app is recorded as the cloud reads it for this host, not as the client says.
  defineMethod({
    name: 'bots.slack.adoptApp',
    permission: 'accounts-admin',
    share: SHARE_BY_BOT,
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotSlackSetUp,
    handler: async (
      { botId, teamId },
      context
    ): Promise<RpcResultByMethod['bots.slack.adoptApp']> => {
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
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotSlackBot,
    handler: async (
      { botId, teamId },
      context
    ): Promise<RpcResultByMethod['bots.slack.remove']> => {
      const cloud = context.runtime.parts.bots.getConnectorCloud()
      const account = cloud?.knownAccount() ?? null
      const accountChanged = (): boolean => (cloud?.knownAccount() ?? null) !== account
      const bot = context.runtime.parts.bots.records.list().find((saved) => saved.id === botId)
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
    // Gated on bots.slack-post-as.v1; older hosts refuse it here.
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotSlackPostAs,
    handler: async (
      { botId, ...request },
      context
    ): Promise<RpcResultByMethod['bots.slack.setPostAs']> =>
      withHostCloudClient(context, (client) => client.setSlackPostAs(botId, { v: 1, ...request }))
  }),
  defineMethod({
    name: 'bots.slack.members',
    permission: 'accounts-admin',
    share: SHARE_BY_BOT,
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotSlackMembers,
    handler: async (
      { botId, query, teamId },
      context
    ): Promise<RpcResultByMethod['bots.slack.members']> =>
      withHostCloudClient(context, (client) => client.slackMembers(botId, query, teamId))
  })
]
