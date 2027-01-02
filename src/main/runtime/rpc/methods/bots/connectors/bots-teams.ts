// `bots.teams.*`: a bot's Microsoft Teams app in each company, as this host's own Orca account.
import { BOT_SLACK_DESKTOP_ERRORS, type BotSlackResult } from '#shared/connector-bot-slack-contract'
import { botTeamsCompanies, teamsMembersOf } from '#shared/bot-types'
import {
  BOT_TEAMS_OFF,
  BOT_TEAMS_OWNER_SETS_UP,
  BOT_TEAMS_SIGN_IN_BUSY,
  TeamsCompanyDomain,
  type ConnectorBotTeamsRemoveResponse,
  type ConnectorBotTeamsSetupResponse
} from '#shared/connector-bot-teams-contract'
import { listsTeams, takesTeamsTeammateSetup } from '#shared/connector-cloud-features'
import { outsideActiveRpcCall } from '../../../callers/active-call'
import { CONNECT_ACCOUNT_CHANGED } from '#shared/connectors/connector-cloud-contract'
import {
  BotTeamsBot,
  BotTeamsCompany,
  BotTeamsLinkMe,
  BotTeamsPeople,
  BotTeamsRedeem,
  BotTeamsSetUp,
  BotTeamsWait
} from '#shared/rpc-contract/bots-connector-setup-params'
import {
  withBotsCloudClient,
  type BotsCloudClient
} from '../../../../../connector-cloud/bots-cloud-client'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { SHARE_BY_BOT, SHARE_SCOPED } from '#shared/bots/sharing/bot-share-rpc-methods'
import {
  actingTeammateOf,
  botShareScopeOf,
  endSignInWithAccess
} from '../../../../../bots/team-share/bot-share-chats'
import {
  botShareLocalConnectorAnswer,
  botShareTeamsTripAnswer,
  viewedAnswer
} from '../../../../../bots/team-share/bot-share-connector-views'
import { botShareScopedView } from '../../../../../bots/team-share/bot-share-scoped-view'
import {
  cancelConnectorConnect,
  connectorTripStarters,
  redeemConnectorFallback
} from '../../../../../connector-cloud/connector-connect'
import {
  isConnectorTripOpen,
  startConnectorTrip,
  waitConnectorTrip
} from '../../../../../connector-cloud/connector-connect-trips'
import { defineMethod, type RpcContext } from '../../../core'
import { withHostCloudClient } from './bots-slack'
import { recordTeams, savedOf, teamsDisconnects } from './teams-record'
import { MEMBER_SCOPED } from '../../../callers/rpc-method-callers'

/** Runs `run` only once the cloud's hello answer lists Teams for this account; else no Teams request leaves.
 *  `whenOff` is what is left to do on this computer once it answered without. `onlyReads`: no window or
 *  phone hears of a change. */
async function withTeams<T>(
  context: RpcContext,
  run: (
    client: BotsCloudClient,
    accountChanged: () => boolean,
    features: ReadonlySet<string>
  ) => Promise<BotSlackResult<T>>,
  {
    whenOff,
    onlyReads = false
  }: {
    whenOff?: (accountChanged: () => boolean) => Promise<BotSlackResult<T>>
    onlyReads?: boolean
  } = {}
): Promise<BotSlackResult<T>> {
  context.runtime.parts.bots.records.assertEnabled()
  const cloud = context.runtime.parts.bots.getConnectorCloud()
  const account = cloud?.signedInAccount() ?? null
  if (!cloud || account === null) {
    return { ok: false, error: BOT_SLACK_DESKTOP_ERRORS.signedOut }
  }
  const accountChanged = (): boolean => cloud.signedInAccount() !== account
  return cloud.withConnection(
    async () => {
      const features = cloud.cloudFeatures()
      if (accountChanged()) {
        return { ok: false, error: CONNECT_ACCOUNT_CHANGED }
      }
      if (!features) {
        return { ok: false, error: BOT_SLACK_DESKTOP_ERRORS.unreachable }
      }
      if (!listsTeams(features)) {
        return whenOff?.(accountChanged) ?? { ok: false, error: BOT_TEAMS_OFF }
      }
      return onlyReads
        ? withBotsCloudClient(cloud, (client) => run(client, accountChanged, features))
        : withHostCloudClient(context, (client) => run(client, accountChanged, features))
    },
    { temporary: true }
  )
}

/** What a screen asks and nothing is changed by. A teammate gets a refusal as its code alone: its words are
 *  the cloud's or Microsoft's own. */
async function lookUp<T>(
  context: RpcContext,
  run: (client: BotsCloudClient) => Promise<BotSlackResult<T>>
): Promise<BotSlackResult<T>> {
  const answer = await withTeams(context, run, { onlyReads: true })
  return botShareScopeOf(context) ? botShareLocalConnectorAnswer(answer) : answer
}

const tripAnswer = <T>(context: RpcContext, answer: BotSlackResult<T>): BotSlackResult<T> =>
  botShareScopeOf(context) ? botShareTeamsTripAnswer(answer) : answer

/** Whose sign-in a trip is: that of who acts in one shared bot (on a view of a workspace its viewer), or
 *  none for the owner's. */
const teammateOf = (context: RpcContext): string | undefined => {
  const scope = botShareScopeOf(context)
  return scope ? `${actingTeammateOf(context)?.accountId ?? 'owner'} ${scope.botId}` : undefined
}
const accountOf = (startedBy: string): string => startedBy.split(' ')[0]

const CHANGED = { ok: false as const, error: CONNECT_ACCOUNT_CHANGED }

/** Ends a setup's trip, asked again whether Teams is on; `startedByOther`: the account changed since it began. */
export const teamsRedeem = (
  context: RpcContext,
  startedByOther = () => false
): Pick<BotsCloudClient, 'redeemConnect'> => ({
  // Checked before connecting too, so nothing is said to the cloud for an account that didn't begin it.
  redeemConnect: async (source, result) =>
    startedByOther()
      ? CHANGED
      : withTeams(context, async (client, accountChanged) => {
          if (startedByOther()) {
            return CHANGED
          }
          const asked = teamsDisconnects()
          const redeemed = await client.redeemConnect(source, result)
          const { teamsSetup, workspace } = (redeemed.ok && redeemed.value) || {}
          if (teamsSetup) {
            // The one time the cloud names the company. Unsaved, the setup still goes on.
            const { botId, company } = teamsSetup
            const named = workspace?.id === company.companyId ? workspace.domain : undefined
            // A broken one is none, so it takes no good one's place.
            const domain = TeamsCompanyDomain.safeParse(named).data
            const change = { seen: [company], asked, domain }
            await recordTeams(context.runtime, botId, change, accountChanged)
          }
          return redeemed
        })
})

const notSaved = (accountChanged: () => boolean) => ({
  ok: false as const,
  error: accountChanged() ? CONNECT_ACCOUNT_CHANGED : BOT_SLACK_DESKTOP_ERRORS.failed
})

export const BOT_TEAMS_METHODS = [
  // The one question before every other: asked for the computer, never for each assistant.
  defineMethod({
    name: 'bots.teams.offered',
    permission: 'accounts-admin',
    share: SHARE_SCOPED,
    callers: { phone: 'refused', teammate: MEMBER_SCOPED },
    params: null,
    handler: (_params, context): Promise<RpcResultByMethod['bots.teams.offered']> =>
      withTeams(
        context,
        async (_client, _accountChanged, features) => ({
          ok: true,
          value: botShareScopedView(context)?.['bots.teams.offered'](features)
        }),
        { onlyReads: true }
      )
  }),
  defineMethod({
    name: 'bots.teams.state',
    permission: 'accounts-admin',
    share: SHARE_BY_BOT,
    callers: { phone: 'refused', teammate: MEMBER_SCOPED },
    params: BotTeamsBot,
    handler: ({ botId }, context): Promise<RpcResultByMethod['bots.teams.state']> =>
      withTeams(context, async (client, accountChanged) => {
        const asked = teamsDisconnects()
        const state = await client.teamsState(botId)
        if (!state.ok) {
          return state
        }
        const seen = state.value.companies
        // Whoever reads a state now is not who brought it about.
        const saved = await outsideActiveRpcCall(() =>
          recordTeams(context.runtime, botId, { seen, asked }, accountChanged)
        )
        return saved
          ? viewedAnswer(
              { ok: true, value: { companies: savedOf(context.runtime, botId, seen) } },
              botShareScopedView(context)?.['bots.teams.state']
            )
          : notSaved(accountChanged)
      })
  }),
  defineMethod({
    name: 'bots.teams.setUp',
    permission: 'accounts-admin',
    share: SHARE_BY_BOT,
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: BotTeamsSetUp,
    // The owner's is waited for, cancelled and (without a loopback) redeemed as any trip, through
    // `bots.connect.*`; a teammate's page is on their own computer, so it ends at `bots.teams.redeem`.
    handler: async (
      { botId, switchAccount = false, returnTo, clientLoopback },
      context
    ): Promise<RpcResultByMethod['bots.teams.setUp']> => {
      const startedBy = teammateOf(context)
      const answer = await withTeams(context, async (client, accountChanged, features) => {
        if (startedBy && !takesTeamsTeammateSetup(features)) {
          return { ok: false, error: BOT_TEAMS_OWNER_SETS_UP }
        }
        // The owner is never kept waiting: once theirs has started, a teammate's ends and says so.
        const mine = (starter: string): boolean =>
          accountOf(starter) === accountOf(startedBy ?? 'owner')
        if (startedBy && !connectorTripStarters().every(mine)) {
          return { ok: false, error: BOT_TEAMS_SIGN_IN_BUSY }
        }
        const said: Partial<ConnectorBotTeamsSetupResponse> = {}
        const trip = await startConnectorTrip(
          'teams',
          {
            ...teamsRedeem(context, accountChanged),
            startConnect: async (_source, options) => {
              const setUp = startedBy
                ? await client.setUpTeamsAsTeammate(botId, options)
                : await client.setUpTeams(botId, options)
              if (accountChanged()) {
                return CHANGED
              }
              Object.assign(said, setUp.ok ? setUp.value : {})
              return setUp
            }
          },
          { switchAccount, returnTo: startedBy ? 'client' : returnTo, clientLoopback, startedBy }
        )
        return trip.ok ? { ok: true, value: { ...said, ...trip.value } } : trip
      })
      if (answer.ok) {
        const { tripId } = answer.value
        endSignInWithAccess(context, {
          isOpen: () => isConnectorTripOpen(tripId),
          end: () => cancelConnectorConnect('teams', startedBy)
        })
      }
      return tripAnswer(context, answer)
    }
  }),
  // A teammate's own setup of the shared bot: whether it still stands, and the two ways it ends here.
  defineMethod({
    name: 'bots.teams.wait',
    permission: 'accounts-admin',
    share: SHARE_BY_BOT,
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: BotTeamsWait,
    handler: ({ tripId }, context): Promise<RpcResultByMethod['bots.teams.wait']> =>
      waitConnectorTrip(tripId, context.signal, teammateOf(context))
  }),
  defineMethod({
    name: 'bots.teams.redeem',
    permission: 'accounts-admin',
    share: SHARE_BY_BOT,
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: BotTeamsRedeem,
    handler: async (
      { botId, result },
      context
    ): Promise<RpcResultByMethod['bots.teams.redeem']> => {
      context.runtime.parts.bots.records.assertEnabled()
      const startedBy = teammateOf(context)
      const redeemed = await redeemConnectorFallback(
        'teams',
        teamsRedeem(context),
        result,
        undefined,
        startedBy
      )
      const setup = redeemed.ok ? redeemed.value.teamsSetup : undefined
      const view = botShareScopedView(context)?.['bots.teams.state']
      if (redeemed.ok && startedBy && setup?.botId !== botId) {
        return { ok: false, error: 'expired' }
      }
      if (!redeemed.ok || !setup || !view) {
        return tripAnswer(context, redeemed)
      }
      const [company] = view({ companies: [setup.company] }).companies
      return { ok: true, value: { ...redeemed.value, teamsSetup: { ...setup, company } } }
    }
  }),
  defineMethod({
    name: 'bots.teams.cancel',
    permission: 'accounts-admin',
    share: SHARE_BY_BOT,
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: BotTeamsBot,
    handler: (_params, context): RpcResultByMethod['bots.teams.cancel'] => {
      cancelConnectorConnect('teams', teammateOf(context))
      return { ok: true, value: undefined }
    }
  }),
  defineMethod({
    name: 'bots.teams.disconnect',
    permission: 'accounts-admin',
    share: SHARE_BY_BOT,
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotTeamsCompany,
    handler: (
      { botId, companyId },
      context
    ): Promise<RpcResultByMethod['bots.teams.disconnect']> => {
      const forget = async (
        accountChanged: () => boolean,
        left?: ConnectorBotTeamsRemoveResponse
      ): Promise<BotSlackResult<ConnectorBotTeamsRemoveResponse | undefined>> => {
        const change = { remove: companyId }
        const saved = await recordTeams(context.runtime, botId, change, accountChanged)
        return saved
          ? { ok: true, value: left?.adminUrl ? left : undefined }
          : notSaved(accountChanged)
      }
      return withTeams(
        context,
        async (client, accountChanged) => {
          const removed = await client.removeTeams(botId, companyId)
          if (removed.ok) {
            return forget(accountChanged, removed.value)
          }
          // Gone from the cloud already: only this computer still lists it.
          return removed.error === 'not_connected' ? forget(accountChanged) : removed
        },
        {
          // Switched off again: what was saved must still come off this computer.
          whenOff: async (accountChanged) => {
            const bot = context.runtime.parts.bots.records
              .list()
              .find((entry) => entry.id === botId)
            const saved =
              bot &&
              (botTeamsCompanies(bot).some((link) => link.companyId === companyId) ||
                teamsMembersOf(bot.members, companyId).length > 0)
            return saved ? forget(accountChanged) : { ok: false, error: BOT_TEAMS_OFF }
          }
        }
      )
    }
  }),
  defineMethod({
    name: 'bots.teams.file',
    permission: 'accounts-admin',
    share: SHARE_BY_BOT,
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotTeamsCompany,
    handler: ({ botId, companyId }, context): Promise<RpcResultByMethod['bots.teams.file']> =>
      lookUp(context, (client) => client.teamsFile(botId, companyId))
  }),
  defineMethod({
    name: 'bots.teams.name',
    permission: 'accounts-admin',
    share: SHARE_BY_BOT,
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotTeamsCompany,
    handler: ({ botId, companyId }, context) =>
      lookUp(context, (client) => client.teamsName(botId, companyId))
  }),
  defineMethod({
    name: 'bots.teams.people',
    permission: 'accounts-admin',
    share: SHARE_BY_BOT,
    // Gated on bots.teams-people.v1; older hosts refuse a phone here.
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotTeamsPeople,
    handler: (
      { botId, companyId, query },
      context
    ): Promise<RpcResultByMethod['bots.teams.people']> =>
      lookUp(context, (client) => client.teamsPeople(botId, companyId, query))
  }),
  // "Link Orca account": links the person who pressed it in Teams to this Orca's own account.
  defineMethod({
    name: 'bots.teams.linkMe',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'accountWide' },
    params: BotTeamsLinkMe,
    handler: ({ pressed, returnTo, clientLoopback }, context) =>
      withTeams(context, (client, accountChanged) =>
        startConnectorTrip(
          'teams',
          {
            ...teamsRedeem(context, accountChanged),
            startConnect: async (_source, options) => {
              const started = await client.linkTeamsPerson(pressed, options)
              return accountChanged() ? CHANGED : started
            }
          },
          { switchAccount: false, returnTo, clientLoopback }
        )
      )
  })
]
