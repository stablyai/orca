import { SHARE_SCOPED } from '#shared/bots/sharing/bot-share-rpc-methods'
import { botShareScopedView } from '../../../../../bots/team-share/bot-share-scoped-view'
import { viewedAnswer } from '../../../../../bots/team-share/bot-share-connector-views'
// `bots.github.*`: the host account's GitHub link and installs, as this host's own Orca account.
import {
  BotGitHubAccountBot,
  BotGitHubConnecting,
  BotGitHubDefaultBot,
  BotGitHubDisconnectAccount,
  BotGitHubSignInParams,
  BotGitHubUnlink,
  BotGitHubUsers
} from '#shared/rpc-contract/bots-connector-setup-params'
import { readGhSignIn } from '../../../../../bots/connectors/bot-local-sign-ins'
import { defineMethod, InvalidArgumentError } from '../../../core'
import { botGitHubOf } from '../../../../../bots/github/bot-github-runtime'
import { botOfWorkerChat } from '../../../../../bots/github/bot-of-worker-chat'
import { BOT_TOKEN_ENDED, botOfToken } from '../../../../../bots/access/bot-of-caller'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { withHostCloudClient } from './bots-slack'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { ConnectorGitHubState } from '#shared/connector-bot-github-contract'
import { MEMBER_FILTERED } from '../../../callers/rpc-method-callers'

export const BOT_GITHUB_METHODS = [
  defineMethod({
    name: 'bots.github.state',
    permission: 'accounts-admin',
    share: SHARE_SCOPED,
    callers: { phone: 'execution-host', teammate: MEMBER_FILTERED },
    params: null,
    // What the owner sees is what the next hello says, so a finished install reaches GitHub at once.
    handler: async (_params, context): Promise<RpcResultByMethod['bots.github.state']> => {
      const shared = botShareScopedView(context)?.['bots.github.state']
      const { bots, host } = context.runtime.parts
      // Read once, so that the answer never waits for a second gh after the cloud.
      const ghSignIn = readGhSignIn()
      // Whose sign-in it is stays with the owner.
      const worksAs = async () =>
        shared
          ? {}
          : botGitHubOf(bots).worksAs(
              bots.records.list(),
              host.servesWithoutWindow(),
              () => ghSignIn
            )
      const [state, gh] = await Promise.all([
        withHostCloudClient(context, (client) => {
          const { runtime } = context
          const read = () => client.githubState()
          const installations = runtime.parts.bots.connectorGitHubInstallations
          return installations
            ? installations.track(
                runtime.parts.bots.getConnectorCloud()?.signedInAccount() ?? null,
                read
              )
            : read()
        }),
        ghSignIn,
        // Starts gh's login read, which is mostly there once the cloud has answered.
        worksAs()
      ])
      const result = state.ok
        ? {
            ...state,
            value: { ...state.value, gh, ...(await worksAs()) } satisfies ConnectorGitHubState
          }
        : state
      return viewedAnswer(result, shared)
    }
  }),
  defineMethod({
    name: 'bots.github.users',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'accountWide' },
    params: BotGitHubUsers,
    handler: async ({ query }, context): Promise<RpcResultByMethod['bots.github.users']> =>
      withHostCloudClient(context, (client) => client.githubUsers(query))
  }),
  defineMethod({
    name: 'bots.github.unlink',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'accountWide' },
    params: BotGitHubUnlink,
    handler: async ({ userId }, context): Promise<RpcResultByMethod['bots.github.unlink']> =>
      withHostCloudClient(context, (client) => client.unlinkGitHub(userId))
  }),
  defineMethod({
    name: 'bots.github.signIn',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotGitHubSignInParams,
    handler: async (
      { botToken, repository },
      { runtime, pairedDeviceId, orchestrationCaller }
    ): Promise<RpcResultByMethod['bots.github.signIn']> => {
      const { bots, orchestration } = runtime.parts
      if (!botToken) {
        const chat = sessionCallerOf(orchestrationCaller)?.sessionId
        const worker = chat ? botOfWorkerChat(bots, orchestration, chat) : null
        return worker
          ? await botGitHubOf(bots).signIn(worker.bot, repository, !worker.working)
          : { as: 'computer' }
      }
      bots.records.assertEnabled()
      const caller = botOfToken(runtime, botToken, pairedDeviceId)
      if (caller.kind !== 'bot') {
        throw new InvalidArgumentError(BOT_TOKEN_ENDED)
      }
      return await botGitHubOf(bots).signIn(caller.bot, repository)
    }
  }),
  defineMethod({
    name: 'bots.github.connectAccount',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotGitHubAccountBot,
    handler: async (
      { botId },
      { runtime }
    ): Promise<RpcResultByMethod['bots.github.connectAccount']> => {
      const { bots, host } = runtime.parts
      const bot = bots.records.list().find((entry) => entry.id === botId)
      if (!bot || host.servesWithoutWindow() || !botGitHubOf(bots).mayConnect(bot)) {
        throw new InvalidArgumentError("An account can't be connected to this bot here.")
      }
      return await botGitHubOf(bots).connects.start(botId)
    }
  }),
  defineMethod({
    name: 'bots.github.connectState',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotGitHubConnecting,
    handler: ({ connectId }, { runtime }): Promise<RpcResultByMethod['bots.github.connectState']> =>
      botGitHubOf(runtime.parts.bots).connects.state(connectId)
  }),
  defineMethod({
    name: 'bots.github.useAccount',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotGitHubConnecting,
    handler: async (
      { connectId },
      { runtime }
    ): Promise<RpcResultByMethod['bots.github.useAccount']> => ({
      connected: await botGitHubOf(runtime.parts.bots).connects.use(connectId)
    })
  }),
  defineMethod({
    name: 'bots.github.cancelConnect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotGitHubConnecting,
    handler: ({ connectId }, { runtime }): RpcResultByMethod['bots.github.cancelConnect'] => {
      botGitHubOf(runtime.parts.bots).connects.cancel(connectId)
      return null
    }
  }),
  defineMethod({
    name: 'bots.github.disconnectAccount',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotGitHubDisconnectAccount,
    handler: async (
      { botId, login },
      { runtime }
    ): Promise<RpcResultByMethod['bots.github.disconnectAccount']> => {
      await botGitHubOf(runtime.parts.bots).disconnect(botId, login)
      return null
    }
  }),
  defineMethod({
    name: 'bots.github.setDefaultBot',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'accountWide' },
    params: BotGitHubDefaultBot,
    handler: async (
      { botId, userId },
      context
    ): Promise<RpcResultByMethod['bots.github.setDefaultBot']> =>
      withHostCloudClient(context, (client) => client.setGitHubDefaultBot(botId, userId))
  })
]
