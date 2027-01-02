// A host's GitHub sign-ins for its bots, and what a bot's chat starts with to use them.
import { knownGhLogin, knownGhSignIn } from '../connectors/bot-local-sign-ins'
import { join } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { sharesToolProcess } from '../../agent-acp/acp-launch-registry'
import type { Bot } from '#shared/bot-types'
import { BoundedMap } from '#shared/collections/bounded-map'
import {
  gitHubAppUserAddress,
  type BotGitHubSignIn,
  type GitHubAppUser
} from '#shared/bots/connectors/bot-github-sign-in'
import {
  CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE,
  type GitHubWorksAs
} from '#shared/connectors/connector-works-as'
import type { ConnectorGitHubState } from '#shared/connector-bot-github-contract'
import type { ConnectorGitHubInstallations } from '../../connector-cloud/connector-github-installations'
import type { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import { missesFirstAnswer } from '../../connector-cloud/connector-first-answer'
import { withBotsCloudClient } from '../../connector-cloud/bots-cloud-client'
import { getMainHttpClient } from '../../network/http-client'
import type { BotController } from '../core/bot-controller'
import {
  BotGitHubSignIns,
  botWorksAsApp,
  gitHubIsHandledOutside,
  gitHubWorksAs,
  mayWorkAsApp,
  takesAppSignIn,
  type BotGitHubSignInDeps
} from './bot-github-sign-in'
import { GitHubAccountConnects } from './github-account-connect'
import {
  GitHubAccounts,
  type ConnectedGitHubAccount,
  type GitHubAccountSignIn
} from './github-accounts'
import {
  BOT_GIT_PARAMETERS,
  NEVER_PERSON_GIT_PARAMETERS,
  neverPersonSshEnv,
  NO_GITHUB_GIT_PARAMETERS,
  NO_GITHUB_TOKEN
} from '#shared/bots/connectors/bot-github-stand-in-env'
import { prepareBotGitHubStandIn } from './bot-github-stand-in'
import {
  BOT_GITHUB_ACCOUNT_ENV,
  NO_ACCOUNT,
  noteChatStart,
  noteStartedAccount,
  startedAccount
} from './started-github-account'

type HostBots = {
  records: Pick<BotController, 'shareRoles' | 'list'>
  connectorGitHubInstallations?: Pick<ConnectorGitHubInstallations, 'appUser'> | null
  getConnectorCloud: () => Pick<
    ConnectorCloud,
    'cloudFeatures' | 'signedInAccount' | 'call' | 'awaitsFirstAnswer'
  > | null
}

/** The app "Orca", which GitHub names when a person connects an account. Public, and it has no secret. */
const SIGN_IN_CLIENT_ID = 'Ov23liEPgqEclVZS8b89'
// Any of these of the chat's own may be a gh that is signed in, which the computer's doesn't say.
const GH_SETTINGS = ['GH_CONFIG_DIR', 'XDG_CONFIG_HOME', 'HOME']

// An account connected to the bot comes before any token the chat was given.
const NO_TOKENS = { GH_TOKEN: '', GITHUB_TOKEN: '' }

// Until the cloud has named the app's user; no person's name on GitHub can have the brackets.
const APP_UNREAD = 'orca-bots[bot]'

const byHost = new WeakMap<HostBots, BotGitHub>()

export function botGitHubOf(bots: HostBots): BotGitHub {
  const known = byHost.get(bots) ?? new BotGitHub(bots)
  byHost.set(bots, known)
  return known
}

class BotGitHub {
  private readonly deps: BotGitHubSignInDeps
  private readonly signIns: BotGitHubSignIns
  private firstAnswer: Promise<unknown> | null = null
  private readonly standIns = new BoundedMap<string, boolean>({ maxEntries: 500 })
  readonly accounts: GitHubAccounts
  readonly connects: GitHubAccountConnects

  constructor(private readonly bots: HostBots) {
    this.deps = {
      cloudFeatures: () => bots.getConnectorCloud()?.cloudFeatures() ?? null,
      account: () => bots.getConnectorCloud()?.signedInAccount() ?? null,
      // One that got a new owner neither, while gh here is still its old owner's.
      onTeam: (botId) => bots.records.shareRoles.onTeam(botId) || this.hasPastOwnersGh(botId),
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
    this.accounts = new GitHubAccounts(http)
    this.connects = new GitHubAccountConnects(http, this.accounts, (botId) =>
      bots.records.list().some((bot) => bot.id === botId && this.mayConnect(bot))
    )
  }

  /** Read first, so that no chat's start looks for a bot while this is off. */
  isOn(): boolean {
    return this.deps.cloudFeatures()?.has(CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE) === true
  }

  /** Before the cloud has answered, a connected account still counts; only its clear no ends that. */
  private mayUseConnected(): boolean {
    return this.isOn() || this.deps.cloudFeatures() === null
  }

  /** Whether any chat here may start with something of this; true where the accounts can't be read. */
  async mayChangeChats(): Promise<boolean> {
    if (this.isOn() || !this.mayUseConnected()) {
      return this.isOn()
    }
    if (
      this.bots.getConnectorCloud()?.awaitsFirstAnswer() &&
      this.bots.records.list().some(({ id }) => this.deps.onTeam(id))
    ) {
      return true
    }
    return await this.accounts.byBot().then(
      (accounts) => accounts.size > 0,
      () => true
    )
  }

  /** A team's bot where this is on. Waits for the cloud's first answer, once; without one it counts as on. */
  private async isTeams(bot: Pick<Bot, 'id'>): Promise<boolean> {
    if (this.isOn() || !this.deps.onTeam(bot.id)) {
      return this.isOn() && this.deps.onTeam(bot.id)
    }
    const cloud = this.bots.getConnectorCloud()
    if (!cloud?.awaitsFirstAnswer()) {
      return false
    }
    await (this.firstAnswer ??= missesFirstAnswer(cloud))
    return this.isOn() || cloud.awaitsFirstAnswer()
  }

  /** As last read: one that isn't known yet, or wasn't then, counts as theirs. */
  private hasPastOwnersGh(botId: string): boolean {
    const past = this.bots.records
      .list()
      .find(({ id }) => id === botId)
      ?.pastOwners?.at(-1)
    if (!past || past.gh === null || knownGhSignIn() === 'signed-out') {
      return false
    }
    return !past.gh || (knownGhLogin() ?? past.gh) === past.gh
  }

  /** Whether the bot's rules may say a name: what its chats start with decides that too. */
  mayName(bot: Pick<Bot, 'id'>): boolean {
    return (
      this.isOn() || (this.mayUseConnected() && this.accounts.knownByBot()?.has(bot.id) === true)
    )
  }

  mayWorkAsApp(): boolean {
    return mayWorkAsApp(this.deps)
  }

  /** One that isn't its person where there is no stand-in yet: on Windows, which WSL starts from, and for
   *  agents that aren't known to start their commands with it. Not where that would reach its person's
   *  chats too. As last read, for a connected account. */
  hasNoGitHub(
    bot: Pick<Bot, 'id'>,
    agent: string,
    isConnected = this.accounts.knownByBot()?.has(bot.id) === true,
    isTeams = this.isOn() && this.deps.onTeam(bot.id)
  ): boolean {
    const isOther = !takesAppSignIn(agent)
    return (
      !gitHubIsHandledOutside() &&
      !sharesToolProcess(agent) &&
      ((isTeams && (isOther || process.platform === 'win32')) ||
        (isOther && this.mayUseConnected() && isConnected))
    )
  }

  /** Whether an account can be connected to the bot here. */
  mayConnect(bot: Pick<Bot, 'agent'>): boolean {
    return takesAppSignIn(bot.agent) && this.mayWorkAsApp()
  }

  /** Takes the account off the bot, and whatever is still connecting one to it; with a `login`, only
   *  while it is that one. */
  async disconnect(botId: string, login?: string): Promise<void> {
    if (login !== undefined && (await this.accounts.byBot()).get(botId)?.login !== login) {
      return
    }
    this.connects.drop(botId)
    await this.accounts.disconnect(botId, login)
  }

  async signIn(
    bot: Pick<Bot, 'id'>,
    repository: string | null,
    taskOver = false
  ): Promise<BotGitHubSignIn> {
    // After a worker's task the chat is its person's, who has their own.
    const connected =
      this.mayUseConnected() && !taskOver ? await this.accounts.signIn(bot.id) : null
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
    if (!this.isOn() || gitHubIsHandledOutside()) {
      return {}
    }
    // Accounts that can't be read leave the name open; the person can still connect one again.
    const connected = await this.accounts.byBot().catch(() => null)
    const all = await Promise.all(
      bots.map(async (bot) => {
        if (this.hasNoGitHub(bot, bot.agent)) {
          return { botId: bot.id, as: { kind: 'none' as const } }
        }
        const own = takesAppSignIn(bot.agent) ? connected?.get(bot.id) : undefined
        const isOpen = connected === null || own === null
        const as = isOpen
          ? null
          : (connectedName(bot, connected) ?? (await gitHubWorksAs(deps, bot)))
        return {
          botId: bot.id,
          ...(as ? { as } : {}),
          ...(this.mayConnect(bot) ? { mayConnect: true as const } : {})
        }
      })
    )
    const worksAs = all.filter((bot) => bot.as || bot.mayConnect)
    return worksAs.length > 0 ? { worksAs } : {}
  }

  /** Whether the chat was started to work as the app, or without GitHub; a token its project gave it comes first there. */
  hasStandIn(sessionId: string): boolean {
    return this.standIns.get(sessionId) === true
  }

  /** No I/O: whether any bot's account changed since the chat's agent started. */
  mayHaveOtherAccount(sessionId: string): boolean {
    const { account = null, revision } = startedAccount(sessionId) ?? {}
    return account !== null && this.mayUseConnected() && revision !== this.accounts.revision
  }

  /** For a start without an account; while this is clearly off, any account counts later as a change. */
  noteStartWithoutAccount(sessionId: string): void {
    noteStartedAccount(
      sessionId,
      NO_ACCOUNT,
      this.mayUseConnected() ? this.accounts.revision : undefined
    )
  }

  /** Whether the chat's next start would name another account than its agent was started with. */
  async hasOtherAccount(
    sessionId: string,
    botOfChat: () => Promise<Pick<Bot, 'id'> | null>
  ): Promise<boolean> {
    const account = startedAccount(sessionId)?.account
    if (!account || !this.mayHaveOtherAccount(sessionId)) {
      return false
    }
    const { revision } = this.accounts
    const bot = await botOfChat()
    if (accountNamed(bot ? await this.connectedTo(bot) : undefined) !== account) {
      return true
    }
    noteStartedAccount(sessionId, account, revision)
    return false
  }

  /** What a chat's environment gains over `env`; nothing where the computer's own gh is used. */
  async launchEnv(
    sessionId: string,
    bot: Pick<Bot, 'id'> | null,
    agent: string,
    env: Readonly<Record<string, string | undefined>>
  ): Promise<Record<string, string>> {
    if (gitHubIsHandledOutside(env)) {
      this.standIns.delete(sessionId)
      return {}
    }
    // Accounts that can't be read count as one: never its person's sign-in by mistake.
    const { revision } = this.accounts
    const connected = bot ? await this.connectedTo(bot) : undefined
    const isConnected = connected !== undefined
    const isApart = !sharesToolProcess(agent)
    const isTeams = bot !== null && isApart && (await this.isTeams(bot))
    const account = accountNamed(connected)
    noteStartedAccount(sessionId, isApart ? account : null, revision)
    noteChatStart(sessionId, isApart && (isConnected || isTeams))
    const named: Record<string, string> =
      isApart && isConnected ? { [BOT_GITHUB_ACCOUNT_ENV]: account } : {}
    if (bot && this.hasNoGitHub(bot, agent, isConnected, isTeams)) {
      this.standIns.set(sessionId, true)
      const appUser = this.bots.connectorGitHubInstallations?.appUser() ?? null
      return { ...noGitHubEnv(env, appUser), ...named }
    }
    const added =
      bot && takesAppSignIn(agent) ? await this.standInEnv(bot, env, connected, isTeams) : {}
    const { GH_TOKEN, GITHUB_TOKEN } = { ...env, ...added }
    const isUsed = Object.keys(added).length > 0 && !GH_TOKEN && !GITHUB_TOKEN
    this.standIns.set(sessionId, isUsed)
    return { ...added, ...named }
  }

  /** A team's bot, and one with an account of its own: its person's gh, keys and name aren't for it. */
  async isNeverItsPerson(bot: Pick<Bot, 'id'>): Promise<boolean> {
    return (await this.connectedTo(bot)) !== undefined || (await this.isTeams(bot))
  }

  /** Null for one that can't be read, which isn't none: each command then asks again, and says so. */
  private connectedTo(bot: Pick<Bot, 'id'>): Promise<ConnectedGitHubAccount | null | undefined> {
    return this.accounts.byBot().then(
      (accounts) => accounts.get(bot.id),
      () => null
    )
  }

  private async standInEnv(
    bot: Pick<Bot, 'id'>,
    env: Readonly<Record<string, string | undefined>>,
    connected: ConnectedGitHubAccount | null | undefined,
    isTeams: boolean
  ): Promise<Record<string, string>> {
    const neverPerson = connected !== undefined || isTeams
    if (!neverPerson) {
      const hasItsOwnGh = GH_SETTINGS.some((name) => env[name] && env[name] !== process.env[name])
      if (!env.ORCA_CLI_COMMAND || hasItsOwnGh || !(await botWorksAsApp(this.deps, bot.id))) {
        return {}
      }
    }
    const root = join(getAppEnvironment().getPath('userData'), 'bot-github')
    const appUser =
      (connected === undefined && this.bots.connectorGitHubInstallations?.appUser()) || null
    const own = neverPerson
      ? { ...NO_TOKENS, ...(connected === null ? {} : commitsAs(connected ?? appUser)) }
      : {}
    try {
      return { ...own, ...(await prepareBotGitHubStandIn(root, env, appUser, neverPerson)) }
    } catch (error) {
      console.warn("[bots] a chat starts without Orca's GitHub sign-in", error)
      // Git asks Orca all the same; the real gh then finds nobody signed in, not the person.
      return neverPerson
        ? {
            ...own,
            GH_CONFIG_DIR: join(root, 'gh'),
            ...neverPersonSshEnv(env),
            GIT_CONFIG_PARAMETERS:
              `${env.GIT_CONFIG_PARAMETERS ?? ''} ${BOT_GIT_PARAMETERS} ${NEVER_PERSON_GIT_PARAMETERS}`.trim()
          }
        : {}
    }
  }
}

/** Nothing where this computer's GitHub sign-in is handled outside of it. */
export function noGitHubEnv(
  env: Readonly<Record<string, string | undefined>>,
  appUser: GitHubAppUser | null = null
): Record<string, string> {
  return gitHubIsHandledOutside(env)
    ? {}
    : {
        GH_TOKEN: NO_GITHUB_TOKEN,
        GITHUB_TOKEN: NO_GITHUB_TOKEN,
        ...commitsAs(appUser),
        ...neverPersonSshEnv(env),
        GIT_CONFIG_PARAMETERS:
          `${env.GIT_CONFIG_PARAMETERS ?? ''} ${NO_GITHUB_GIT_PARAMETERS}`.trim()
      }
}

/** As a chat's environment names it. */
const accountNamed = (account: ConnectedGitHubAccount | null | undefined): string =>
  account === undefined ? NO_ACCOUNT : (account?.userId ?? 'unreadable')

/** Before any name git is set to: a connected account's commits are its own, a team's bot's the app's. */
function commitsAs(user: GitHubAppUser | null): Record<string, string> {
  const name = user?.login ?? APP_UNREAD
  const email = user ? gitHubAppUserAddress(user) : `${APP_UNREAD}@users.noreply.github.com`
  return {
    GIT_AUTHOR_NAME: name,
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: name,
    GIT_COMMITTER_EMAIL: email
  }
}

/** The account connected to the bot, for the agents that are started with it. */
export function connectedName(
  bot: Pick<Bot, 'id' | 'agent'>,
  connected: ReadonlyMap<string, ConnectedGitHubAccount | null>
): Extract<GitHubWorksAs, { name: string }> | undefined {
  const account = takesAppSignIn(bot.agent) ? connected.get(bot.id) : undefined
  if (!account) {
    return undefined
  }
  return account.stopped
    ? { kind: 'stopped', name: account.login }
    : { kind: 'account', name: account.login, connected: true }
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
