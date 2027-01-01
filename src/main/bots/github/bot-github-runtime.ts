// A host's GitHub sign-ins for its bots, and what a bot's chat starts with to use them.
import { join } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { Bot } from '#shared/bot-types'
import { BoundedMap } from '#shared/collections/bounded-map'
import type { BotGitHubSignIn } from '#shared/bots/connectors/bot-github-sign-in'
import { CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE } from '#shared/connectors/connector-works-as'
import type { ConnectorGitHubState } from '#shared/connector-bot-github-contract'
import type { ConnectorGitHubInstallations } from '../../connector-cloud/connector-github-installations'
import type { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import { withBotsCloudClient } from '../../connector-cloud/bots-cloud-client'
import type { BotController } from '../core/bot-controller'
import {
  BotGitHubSignIns,
  botWorksAsApp,
  gitHubWorksAs,
  mayWorkAsApp,
  type BotGitHubSignInDeps
} from './bot-github-sign-in'
import { prepareBotGitHubStandIn } from './bot-github-stand-in'

type HostBots = {
  records: Pick<BotController, 'shareRoles'>
  /** The state it keeps is read before the hello that says whether this is on. */
  connectorGitHubInstallations?: Pick<ConnectorGitHubInstallations, 'appUser'> | null
  getConnectorCloud: () => Pick<ConnectorCloud, 'cloudFeatures' | 'signedInAccount' | 'call'> | null
}

// Any of these of the chat's own may be a gh that is signed in, which the computer's doesn't say.
const GH_SETTINGS = ['GH_CONFIG_DIR', 'XDG_CONFIG_HOME', 'HOME']

const byHost = new WeakMap<HostBots, BotGitHub>()

export function botGitHubOf(bots: HostBots): BotGitHub {
  const known = byHost.get(bots) ?? new BotGitHub(bots)
  byHost.set(bots, known)
  return known
}

class BotGitHub {
  private readonly deps: BotGitHubSignInDeps
  private readonly signIns: BotGitHubSignIns
  private readonly standIns = new BoundedMap<string, boolean>({ maxEntries: 500 })

  constructor(private readonly bots: HostBots) {
    this.deps = {
      cloudFeatures: () => bots.getConnectorCloud()?.cloudFeatures() ?? null,
      account: () => bots.getConnectorCloud()?.signedInAccount() ?? null,
      onTeam: (botId) => bots.records.shareRoles.onTeam(botId),
      ask: (botId, repository) =>
        withBotsCloudClient(bots.getConnectorCloud(), (client) =>
          client.gitHubBotSignIn(botId, repository)
        )
    }
    this.signIns = new BotGitHubSignIns(this.deps)
  }

  /** Read first, so that no chat's start looks for a bot while this is off. */
  isOn(): boolean {
    return this.deps.cloudFeatures()?.has(CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE) === true
  }

  mayWorkAsApp(bot: Pick<Bot, 'id'>): boolean {
    return mayWorkAsApp(this.deps, bot.id)
  }

  signIn(
    bot: Pick<Bot, 'id'>,
    repository: string | null,
    taskOver = false
  ): Promise<BotGitHubSignIn> {
    return this.signIns.signIn(bot, repository, taskOver)
  }

  /** Whose name each bot works under; nothing while the account isn't on for it. */
  async worksAs(
    bots: readonly Bot[],
    ghSignIn?: BotGitHubSignInDeps['ghSignIn']
  ): Promise<Pick<ConnectorGitHubState, 'worksAs'>> {
    const deps = { ...this.deps, ghSignIn }
    const all = await Promise.all(
      bots.map(async (bot) => ({ botId: bot.id, as: await gitHubWorksAs(deps, bot) }))
    )
    const worksAs = all.flatMap(({ botId, as }) => (as ? [{ botId, as }] : []))
    return worksAs.length > 0 ? { worksAs } : {}
  }

  /** Whether the chat was started to work as the app; a token its project gave it comes first there. */
  hasStandIn(sessionId: string): boolean {
    return this.standIns.get(sessionId) === true
  }

  /** What a chat's environment gains over `env`; nothing where the computer's own gh is used. */
  async launchEnv(
    sessionId: string,
    bot: Pick<Bot, 'id'> | null,
    env: Readonly<Record<string, string | undefined>>
  ): Promise<Record<string, string>> {
    const added = bot ? await this.standInEnv(bot, env) : {}
    const isUsed = Object.keys(added).length > 0 && !env.GH_TOKEN && !env.GITHUB_TOKEN
    this.standIns.set(sessionId, isUsed)
    return added
  }

  private async standInEnv(
    bot: Pick<Bot, 'id'>,
    env: Readonly<Record<string, string | undefined>>
  ): Promise<Record<string, string>> {
    if (
      !env.ORCA_CLI_COMMAND ||
      GH_SETTINGS.some((name) => env[name] && env[name] !== process.env[name]) ||
      !(await botWorksAsApp(this.deps, bot.id))
    ) {
      return {}
    }
    const root = join(getAppEnvironment().getPath('userData'), 'bot-github')
    try {
      const appUser = this.bots.connectorGitHubInstallations?.appUser() ?? null
      return await prepareBotGitHubStandIn(root, env, appUser)
    } catch (error) {
      console.warn("[bots] a chat starts without Orca's GitHub sign-in", error)
      return {}
    }
  }
}
