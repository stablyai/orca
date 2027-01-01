// A host's GitHub sign-ins for its bots, and what a bot's chat starts with to use them.
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import * as z from 'zod'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { Bot } from '#shared/bot-types'
import type { BotGitHubSignIn, GitHubAppUser } from '#shared/bots/connectors/bot-github-sign-in'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE } from '#shared/connectors/connector-works-as'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import { withBotsCloudClient } from '../../connector-cloud/bots-cloud-client'
import { getMainHttpClient } from '../../network/http-client'
import type { BotController } from '../core/bot-controller'
import { BotGitHubSignIns, botWorksAsApp, type BotGitHubSignInDeps } from './bot-github-sign-in'
import { prepareBotGitHubStandIn, putInPlace } from './bot-github-stand-in'

type HostBots = {
  records: Pick<BotController, 'shareRoles'>
  getConnectorCloud: () => Pick<
    ConnectorCloud,
    'cloudFeatures' | 'signedInAccount' | 'call' | 'withConnection'
  > | null
}

const LOOKUP_TIMEOUT_MS = 3_000
const ASK_AGAIN_MS = 5 * 60_000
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
  private asked: {
    account: string
    at: number
    features: Promise<ReadonlySet<string> | null>
  } | null = null

  constructor(private readonly bots: HostBots) {
    this.deps = {
      cloudFeatures: () => this.cloudFeatures(),
      isOff: () => {
        const cloud = bots.getConnectorCloud()
        const known = cloud?.cloudFeatures()
        return (
          !cloud?.signedInAccount() || known?.has(CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE) === false
        )
      },
      account: () => bots.getConnectorCloud()?.signedInAccount() ?? null,
      onTeam: (botId) => bots.records.shareRoles.teamOf(botId) !== undefined,
      ask: (botId, repository) =>
        withBotsCloudClient(bots.getConnectorCloud(), (client) =>
          client.gitHubBotSignIn(botId, repository)
        )
    }
    this.signIns = new BotGitHubSignIns(this.deps)
  }

  /** What the cloud offers this account. A host whose bots have no connector holds no connection to
   *  hear it, so it asks once and keeps the answer a while, a missing one too. */
  private async cloudFeatures(): Promise<ReadonlySet<string> | null> {
    const cloud = this.bots.getConnectorCloud()
    const account = cloud?.signedInAccount()
    if (!cloud || !account) {
      return null
    }
    const known = cloud.cloudFeatures()
    if (known) {
      return known
    }
    if (this.asked?.account !== account || Date.now() - this.asked.at > ASK_AGAIN_MS) {
      const features = withTimeout(
        cloud.withConnection(async () => cloud.cloudFeatures()),
        LOOKUP_TIMEOUT_MS,
        null
      ).catch(() => null)
      this.asked = { account, at: Date.now(), features }
    }
    return await this.asked.features
  }

  signIn(bot: Pick<Bot, 'id'>, repository: string | null): Promise<BotGitHubSignIn> {
    return this.signIns.signIn(bot, repository)
  }

  /** What a chat's environment gains over `env`; nothing where the computer's own gh is used. */
  async launchEnv(
    bot: Pick<Bot, 'id'>,
    env: Readonly<Record<string, string | undefined>>
  ): Promise<Record<string, string>> {
    // Windows needs a real program for the stand-in: a .cmd file damages longer texts.
    if (
      process.platform === 'win32' ||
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
