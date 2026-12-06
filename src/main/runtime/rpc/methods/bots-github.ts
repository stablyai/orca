import { SHARE_SCOPED } from '../../../../shared/bots/bot-share-rpc-methods'
import { botShareScopedView } from '../../../bots/team-share/bot-share-scoped-view'
import { viewedAnswer } from '../../../bots/team-share/bot-share-connector-views'
// `bots.github.*`: the host account's GitHub link and installs, as this host's own Orca account.
import {
  BotGitHubDefaultBot,
  BotGitHubUnlink,
  BotGitHubUsers
} from '../../../../shared/rpc-contract/bots-connector-setup-params'
import { linksBelongToOtherAccount } from '../../../../shared/bot-link-owners'
import { CONNECT_ACCOUNT_CHANGED } from '../../../../shared/connectors/connector-cloud-contract'
import { readGhSignIn } from '../../../bots/bot-local-sign-ins'
import { defineMethod } from '../core'
import { withHostCloudClient } from './bots-slack'

export const BOT_GITHUB_METHODS = [
  defineMethod({
    name: 'bots.github.state',
    permission: 'accounts-admin',
    share: SHARE_SCOPED,
    params: null,
    // What the owner sees is what the next hello says, so a finished install reaches GitHub at once.
    handler: async (_params, context) => {
      const [state, gh] = await Promise.all([
        withHostCloudClient(context, (client) => {
          const { runtime } = context
          const read = () => client.githubState()
          const installations = runtime.connectorGitHubInstallations
          return installations
            ? installations.track(runtime.getConnectorCloud()?.signedInAccount() ?? null, read)
            : read()
        }),
        readGhSignIn()
      ])
      const result = state.ok ? { ...state, value: { ...state.value, gh } } : state
      return viewedAnswer(result, botShareScopedView(context)?.['bots.github.state'])
    }
  }),
  defineMethod({
    name: 'bots.github.users',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotGitHubUsers,
    handler: async ({ query }, context) =>
      withHostCloudClient(context, (client) => client.githubUsers(query))
  }),
  defineMethod({
    name: 'bots.github.unlink',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotGitHubUnlink,
    handler: async ({ userId }, context) => {
      const cloud = context.runtime.getConnectorCloud()
      const account = cloud?.signedInAccount?.() ?? cloud?.knownAccount() ?? null
      const matching = context.runtime.bots
        .list()
        .flatMap((bot) => (bot.github ? [bot.github] : []))
      if (linksBelongToOtherAccount(matching, account)) {
        return { ok: false as const, error: CONNECT_ACCOUNT_CHANGED }
      }
      return withHostCloudClient(context, (client) => client.unlinkGitHub(userId))
    }
  }),
  defineMethod({
    name: 'bots.github.setDefaultBot',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotGitHubDefaultBot,
    handler: async ({ botId, userId }, context) =>
      withHostCloudClient(context, (client) => client.setGitHubDefaultBot(botId, userId))
  })
]
