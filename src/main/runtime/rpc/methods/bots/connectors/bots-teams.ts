// `bots.teams.*`: a bot's Microsoft Teams app in each company, as this host's own Orca account.
import { BOT_SLACK_DESKTOP_ERRORS, type BotSlackResult } from '#shared/connector-bot-slack-contract'
import { BOT_TEAMS_OFF } from '#shared/connector-bot-teams-contract'
import { CONNECTOR_CLOUD_TEAMS_FEATURE } from '#shared/connector-cloud-features'
import { CONNECT_ACCOUNT_CHANGED } from '#shared/connectors/connector-cloud-contract'
import { BotTeamsBot, BotTeamsCompany } from '#shared/rpc-contract/bots-connector-setup-params'
import type { BotsCloudClient } from '../../../../../connector-cloud/bots-cloud-client'
import { defineMethod, type RpcContext } from '../../../core'
import { withHostCloudClient } from './bots-slack'
import { recordTeams } from './teams-record'

/** Runs `run` only once the cloud's hello answer lists Teams for this account; else no Teams request leaves. */
async function withTeams<T>(
  context: RpcContext,
  run: (client: BotsCloudClient, accountChanged: () => boolean) => Promise<BotSlackResult<T>>
): Promise<BotSlackResult<T>> {
  context.runtime.bots.assertEnabled()
  const cloud = context.runtime.getConnectorCloud()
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
      if (!features?.has(CONNECTOR_CLOUD_TEAMS_FEATURE)) {
        return {
          ok: false,
          error: features ? BOT_TEAMS_OFF : BOT_SLACK_DESKTOP_ERRORS.unreachable
        }
      }
      return withHostCloudClient(context, (client) => run(client, accountChanged))
    },
    { temporary: true }
  )
}

const notSaved = (accountChanged: () => boolean) => ({
  ok: false as const,
  error: accountChanged() ? CONNECT_ACCOUNT_CHANGED : BOT_SLACK_DESKTOP_ERRORS.failed
})

export const BOT_TEAMS_METHODS = [
  defineMethod({
    name: 'bots.teams.state',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'accountWide' },
    params: BotTeamsBot,
    handler: ({ botId }, context) =>
      withTeams(context, async (client, accountChanged) => {
        const before = context.runtime.bots.list().find((bot) => bot.id === botId)
        const state = await client.teamsState(botId)
        if (!state.ok || !before) {
          return state
        }
        const seen = state.value.companies
        const saved = await recordTeams(context.runtime, botId, { seen, before }, accountChanged)
        return saved ? state : notSaved(accountChanged)
      })
  }),
  defineMethod({
    name: 'bots.teams.setUp',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'accountWide' },
    params: BotTeamsBot,
    handler: ({ botId }, context) => withTeams(context, (client) => client.setUpTeams(botId))
  }),
  defineMethod({
    name: 'bots.teams.disconnect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'accountWide' },
    params: BotTeamsCompany,
    handler: ({ botId, companyId }, context) =>
      withTeams(context, async (client, accountChanged) => {
        const removed = await client.removeTeams(botId, companyId)
        // Gone from the cloud already: only this computer still lists it.
        if (!removed.ok && removed.error !== 'not_connected') {
          return removed
        }
        const saved = await recordTeams(
          context.runtime,
          botId,
          { remove: companyId },
          accountChanged
        )
        return saved ? { ok: true, value: undefined } : notSaved(accountChanged)
      })
  })
]
