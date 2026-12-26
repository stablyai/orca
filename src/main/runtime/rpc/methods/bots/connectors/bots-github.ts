import { SHARE_SCOPED } from '../../../../../../shared/bots/sharing/bot-share-rpc-methods'
import { botShareScopedView } from '../../../../../bots/team-share/bot-share-scoped-view'
import { viewedAnswer } from '../../../../../bots/team-share/bot-share-connector-views'
// `bots.github.*`: the host account's GitHub link and installs, as this host's own Orca account.
import {
  BotGitHubDefaultBot,
  BotGitHubUnlink,
  BotGitHubUsers
} from '../../../../../../shared/rpc-contract/bots-connector-setup-params'
import { readGhSignIn } from '../../../../../bots/connectors/bot-local-sign-ins'
import { defineMethod } from '../../../core'
import { withHostCloudClient } from './bots-slack'

export const BOT_GITHUB_METHODS = [
  defineMethod({
    name: 'bots.github.state',
    permission: 'accounts-admin',
    share: SHARE_SCOPED,
    callers: { phone: 'execution-host', teammate: { class: 'filtered', hostWindow: 'none' } },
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
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotGitHubUsers,
    handler: async ({ query }, context) =>
      withHostCloudClient(context, (client) => client.githubUsers(query))
  }),
  defineMethod({
    name: 'bots.github.unlink',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'accountWide' },
    params: BotGitHubUnlink,
    handler: async ({ userId }, context) =>
      withHostCloudClient(context, (client) => client.unlinkGitHub(userId))
  }),
  defineMethod({
    name: 'bots.github.setDefaultBot',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'accountWide' },
    params: BotGitHubDefaultBot,
    handler: async ({ botId, userId }, context) =>
      withHostCloudClient(context, (client) => client.setGitHubDefaultBot(botId, userId))
  })
]
