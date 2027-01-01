// A host's GitHub sign-ins for its bots, and what a bot's chat starts with to use them.
import { join } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { Bot } from '#shared/bot-types'
import { BoundedMap } from '#shared/collections/bounded-map'
import type { BotGitHubSignIn } from '#shared/bots/connectors/bot-github-sign-in'
import {
  CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE,
  type ConnectorWorksAs
} from '#shared/connectors/connector-works-as'
import type { ConnectorGitHubState } from '#shared/connector-bot-github-contract'
import type { ConnectorGitHubInstallations } from '../../connector-cloud/connector-github-installations'
import type { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import { withBotsCloudClient } from '../../connector-cloud/bots-cloud-client'
import { getMainHttpClient } from '../../network/http-client'
import type { BotController } from '../core/bot-controller'
import {
  BotGitHubSignIns,
  botWorksAsApp,
  gitHubWorksAs,
  mayWorkAsApp,
  takesAppSignIn,
  type BotGitHubSignInDeps
} from './bot-github-sign-in'
import { GitHubAccountConnects } from './github-account-connect'
import {
  GitHubAccounts,
  gitHubAccountsPath,
  type ConnectedGitHubAccount,
  type GitHubAccountSignIn
} from './github-accounts'
import { prepareBotGitHubStandIn } from './bot-github-stand-in'

type HostBots = {
  records: Pick<BotController, 'shareRoles'>
  connectorGitHubInstallations?: Pick<ConnectorGitHubInstallations, 'appUser'> | null
  getConnectorCloud: () => Pick<ConnectorCloud, 'cloudFeatures' | 'signedInAccount' | 'call'> | null
}

/** The app "Orca", which GitHub names when a person connects an account. Public, and it has no secret. */
const SIGN_IN_CLIENT_ID = 'Ov23liEPgqEclVZS8b89'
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
  readonly accounts: GitHubAccounts
  readonly connects: GitHubAccountConnects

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
    const http = {
      fetch: (url: string, init: RequestInit) => getMainHttpClient().fetch(url, init),
      clientId: SIGN_IN_CLIENT_ID
    }
    this.accounts = new GitHubAccounts(gitHubAccountsPath(), http)
    this.connects = new GitHubAccountConnects(http, this.accounts)
  }

  /** Read first, so that no chat's start looks for a bot while this is off. */
  isOn(): boolean {
    return this.deps.cloudFeatures()?.has(CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE) === true
  }

  mayWorkAsApp(bot: Pick<Bot, 'id'>): boolean {
    return mayWorkAsApp(this.deps, bot.id)
  }

  /** Whether an account can be connected to the bot here. A team's bot has nobody to ask yet. */
  mayConnect(bot: Pick<Bot, 'id' | 'agent'>): boolean {
    return takesAppSignIn(bot.agent) && this.mayWorkAsApp(bot)
  }

  async signIn(
    bot: Pick<Bot, 'id'>,
    repository: string | null,
    taskOver = false
  ): Promise<BotGitHubSignIn> {
    // After a worker's task the chat is its person's, who has their own.
    const connected = this.isOn() && !taskOver ? await this.accounts.signIn(bot.id) : null
    return connected
      ? connectedAnswer(connected)
      : await this.signIns.signIn(bot, repository, taskOver)
  }

  /** Whose name each bot works under; nothing while the account isn't on for it. */
  async worksAs(
    bots: readonly Bot[],
    ghSignIn?: BotGitHubSignInDeps['ghSignIn']
  ): Promise<Pick<ConnectorGitHubState, 'worksAs'>> {
    const deps = { ...this.deps, ghSignIn }
    if (!this.isOn()) {
      return {}
    }
    const connected = await this.accounts.byBot()
    const all = await Promise.all(
      bots.map(async (bot) => ({
        botId: bot.id,
        as: connectedName(bot, connected) ?? (await gitHubWorksAs(deps, bot)),
        ...(this.mayConnect(bot) ? { mayConnect: true as const } : {})
      }))
    )
    const worksAs = all.flatMap(({ as, ...bot }) => (as ? [{ ...bot, as }] : []))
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
      GH_SETTINGS.some((name) => env[name] && env[name] !== process.env[name])
    ) {
      return {}
    }
    // One that can't be read isn't none: each command then asks again, and says so.
    const connected = await this.accounts.byBot().then(
      (accounts) => accounts.get(bot.id),
      () => null
    )
    if (connected === undefined && !(await botWorksAsApp(this.deps, bot.id))) {
      return {}
    }
    const root = join(getAppEnvironment().getPath('userData'), 'bot-github')
    try {
      const user =
        connected === undefined
          ? (this.bots.connectorGitHubInstallations?.appUser() ?? null)
          : connected
      const standIn = await prepareBotGitHubStandIn(root, env, user)
      return connected === undefined ? standIn : { ...withoutOwnTokens(env), ...standIn }
    } catch (error) {
      if (connected !== undefined) {
        throw error
      }
      console.warn("[bots] a chat starts without Orca's GitHub sign-in", error)
      return {}
    }
  }
}

/** The account connected to the bot, for the agents that are started with it. */
export function connectedName(
  bot: Pick<Bot, 'id' | 'agent'>,
  connected: ReadonlyMap<string, ConnectedGitHubAccount>
): Exclude<ConnectorWorksAs, { kind: 'bot' }> | undefined {
  const account = takesAppSignIn(bot.agent) ? connected.get(bot.id) : undefined
  return account?.stopped
    ? { kind: 'stopped', name: account.login }
    : account && { kind: 'account', name: account.login, connected: true }
}

function connectedAnswer(signIn: GitHubAccountSignIn): BotGitHubSignIn {
  switch (signIn.kind) {
    case 'signed-in':
      return { as: 'account', login: signIn.login, token: signIn.token }
    case 'stopped':
      return {
        as: 'nobody',
        never: true,
        message: `The GitHub sign-in of @${signIn.login} stopped working. Ask the bot's owner to connect it again under Connectors › GitHub.`
      }
    case 'unreachable':
      return {
        as: 'nobody',
        never: true,
        message: `Orca couldn't renew the GitHub sign-in of @${signIn.login} just now. Try again in a minute.`
      }
  }
}

/** The computer's own tokens come before any sign-in; one that the project gave the chat stays. */
function withoutOwnTokens(
  env: Readonly<Record<string, string | undefined>>
): Record<string, string> {
  const own = ['GH_TOKEN', 'GITHUB_TOKEN'].filter(
    (name) => env[name] && env[name] === process.env[name]
  )
  return Object.fromEntries(own.map((name) => [name, '']))
}
