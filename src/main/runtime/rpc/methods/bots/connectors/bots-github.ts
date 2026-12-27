import { SHARE_SCOPED } from '../../../../../../shared/bots/sharing/bot-share-rpc-methods'
import { botShareScopedView } from '../../../../../bots/team-share/bot-share-scoped-view'
import { viewedAnswer } from '../../../../../bots/team-share/bot-share-connector-views'
// `bots.github.*`: the host account's GitHub link and installs, as this host's own Orca account.
import {
  BotGitHubDefaultBot,
  BotGitHubSetRepos,
  BotGitHubUnlink,
  BotGitHubUsers
} from '../../../../../../shared/rpc-contract/bots-connector-setup-params'
import { readGhSignIn } from '../../../../../bots/connectors/bot-local-sign-ins'
import { gitHubReposForBot } from '../../../../../bots/connectors/bot-github-repo-choice'
import { defineMethod, InvalidArgumentError } from '../../../core'
import { GITHUB_CHOICE_OWNER_ONLY, ownerDevicesOnly } from '../access/caller-gates'
import { botGitHubRepos, withGitHubRepos } from '#shared/bots/connectors/bot-github-repos'
import { errorMessage } from '#shared/errors/error-message'
import { withHostCloudClient } from './bots-slack'

export const GITHUB_REPOS_CHANGED =
  "This bot's GitHub repositories changed since this was shown; nothing was saved. Look at them again."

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
  }),
  defineMethod({
    name: 'bots.github.setRepos',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotGitHubSetRepos,
    // Widening it gives the bot more of GitHub, so only its owner's own Orca or phone sets it.
    handler: async ({ botId, repos, add, ifCurrently }, context) => {
      ownerDevicesOnly(context, GITHUB_CHOICE_OWNER_ONLY)
      const { runtime } = context
      const bot = runtime.bots.list().find((entry) => entry.id === botId)
      if (!bot?.github) {
        throw new InvalidArgumentError(
          'Connect GitHub to this bot before choosing its repositories.'
        )
      }
      const chosen =
        repos === null
          ? null
          : await gitHubReposForBot(
              botId,
              repos,
              runtime.getConnectorCloud()?.refResolver() ?? null,
              botGitHubRepos(bot) ?? []
            ).catch((error: unknown) => {
              throw new InvalidArgumentError(errorMessage(error))
            })
      // Added to the choice as saved when the write runs, so a concurrent change is kept.
      const updated = await runtime.bots.update(botId, (saved) => {
        const was = saved.github ? botGitHubRepos(saved) : null
        // A card drawn before the choice changed never replaces what its owner didn't see.
        if (ifCurrently && ifCurrently !== (was === null ? 'all' : 'limited')) {
          throw new InvalidArgumentError(GITHUB_REPOS_CHANGED)
        }
        if (!add || chosen === null) {
          return { githubRepos: chosen }
        }
        return was === null ? null : { githubRepos: withGitHubRepos(was, chosen) }
      })
      return { bot: updated }
    }
  })
]
