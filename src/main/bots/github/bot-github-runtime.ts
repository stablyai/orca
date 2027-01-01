// A host's GitHub sign-ins for its bots, and what a bot's chat starts with to use them.
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import * as z from 'zod'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { Bot } from '#shared/bot-types'
import { BoundedMap } from '#shared/collections/bounded-map'
import type { BotGitHubSignIn, GitHubAppUser } from '#shared/bots/connectors/bot-github-sign-in'
import { CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE } from '#shared/connectors/connector-works-as'
import type { ConnectorGitHubState } from '#shared/connector-bot-github-contract'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import { withBotsCloudClient } from '../../connector-cloud/bots-cloud-client'
import { getMainHttpClient } from '../../network/http-client'
import type { BotController } from '../core/bot-controller'
import {
  BotGitHubSignIns,
  botWorksAsApp,
  gitHubWorksAs,
  mayWorkAsApp,
  type BotGitHubSignInDeps
} from './bot-github-sign-in'
import { prepareBotGitHubStandIn, putInPlace } from './bot-github-stand-in'

type HostBots = {
  records: Pick<BotController, 'shareRoles'>
  getConnectorCloud: () => Pick<ConnectorCloud, 'cloudFeatures' | 'signedInAccount' | 'call'> | null
}

const LOOKUP_TIMEOUT_MS = 3_000
// Any of these of the chat's own may be a gh that is signed in, which the computer's doesn't say.
const GH_SETTINGS = ['GH_CONFIG_DIR', 'XDG_CONFIG_HOME', 'HOME']
const AppUser = lazyZodSchema(() =>
  z.object({ login: z.string().min(1), userId: z.string().regex(/^\d+$/) })
)
const GitHubUser = lazyZodSchema(() =>
  z.object({ login: z.string().min(1), id: z.number().int().positive() })
)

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
      return await prepareBotGitHubStandIn(root, env, await this.appUserSoon(root))
    } catch (error) {
      console.warn("[bots] a chat starts without Orca's GitHub sign-in", error)
      return {}
    }
  }

  /** A chat never waits long for the commit name; the next one has it. */
  private appUserSoon(root: string): Promise<GitHubAppUser | null> {
    const late = new Promise<null>((resolve) => {
      setTimeout(() => resolve(null), LOOKUP_TIMEOUT_MS).unref()
    })
    return Promise.race([this.appUser(join(root, 'app-user.json')).catch(() => null), late])
  }

  /** The app's user for the commit address, kept once read; null while it can't be. Its number is
   *  the user's own, not the app's: with the app's, GitHub links the commit to nobody. */
  private async appUser(file: string): Promise<GitHubAppUser | null> {
    const kept = await readFile(file, 'utf8')
      .then((text) => AppUser.safeParse(JSON.parse(text)).data)
      .catch(() => undefined)
    if (kept) {
      return kept
    }
    const state = await withBotsCloudClient(this.bots.getConnectorCloud(), (client) =>
      client.githubState()
    )
    const slug = state.ok && /\/apps\/([a-z0-9-]+)\//.exec(state.value.installUrl)?.[1]
    if (!slug) {
      return null
    }
    try {
      const answer = await getMainHttpClient().fetch(
        `https://api.github.com/users/${slug}%5Bbot%5D`,
        { signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS) }
      )
      const { login, id } = GitHubUser.parse(await answer.json())
      const user = { login, userId: String(id) }
      await mkdir(dirname(file), { recursive: true })
      await putInPlace(file, JSON.stringify(user), 0o600)
      return user
    } catch {
      return null
    }
  }
}
