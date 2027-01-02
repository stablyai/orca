// Whose GitHub sign-in a bot's git and gh use: the computer's own, and where it has none the Orca
// app's, one hour and one repository at a time. Sign-ins stay in memory and are never logged.
import type { Bot } from '#shared/bot-types'
import { BoundedMap } from '#shared/collections/bounded-map'
import type { BotSlackResult } from '#shared/connector-bot-slack-contract'
import type {
  BotGitHubSignIn,
  ConnectorGitHubBotSignIn
} from '#shared/bots/connectors/bot-github-sign-in'
import {
  CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE,
  type GitHubWorksAs
} from '#shared/connectors/connector-works-as'
import type { z } from 'zod'
import { hasGitLogin, knownGhLogin, readGhSignIn } from '../connectors/bot-local-sign-ins'

type CloudSignIn = z.infer<typeof ConnectorGitHubBotSignIn>
type AppSignIn = Extract<BotGitHubSignIn, { as: 'app' }>

// One is asked for again while it still has this long, so a push never starts on an ending one.
const RENEW_BEFORE_MS = 10 * 60_000
// Somebody may be allowing code on GitHub right now.
const KEEP_WITHOUT_CODE_MS = 60_000
// The cloud hears of a new bot right after it is made, mostly within a second: 9.5 seconds in all.
const ASK_AGAIN_AFTER_MS = [500, 1_000, 2_000, 3_000, 3_000]

const NAME_ONE =
  'The bot signs in to GitHub for one repository at a time. Run this in its folder, or put GH_REPO=owner/name before the command.'

const UNKNOWN =
  "Orca isn't connected to its cloud, so this bot can't work on GitHub just now. Try again in a minute."

// A running chat keeps the stand-in it started with.
const TASK_OVER =
  "This chat's task for the bot is over, so it can't use the bot's GitHub sign-in any more. Start this chat again to go on with your own sign-in; if this computer has none, run `gh auth login` first."

export type BotGitHubSignInDeps = {
  /** As last heard, without asking: a bot on GitHub's connector keeps the connection that says it. */
  cloudFeatures: () => ReadonlySet<string> | null
  account: () => string | null
  onTeam: (botId: string) => boolean
  ask: (botId: string, repository: string) => Promise<BotSlackResult<CloudSignIn>>
  ghSignIn?: typeof readGhSignIn
  now?: () => number
}

/** This computer says so, or its token is exchanged outside of it. */
export function gitHubIsHandledOutside(
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  return (
    process.env.ORCA_GITHUB_SIGN_IN === 'external' || env.GH_TOKEN?.startsWith('orca-ph-') === true
  )
}

/** Whether the bot works as the app here: one of its person's own where nobody is signed in to gh, a
 *  team's always. */
export function mayWorkAsApp(deps: Pick<BotGitHubSignInDeps, 'cloudFeatures'>): boolean {
  return (
    // Windows needs a real program for the stand-in: a .cmd file damages longer texts.
    process.platform !== 'win32' &&
    !gitHubIsHandledOutside() &&
    deps.cloudFeatures()?.has(CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE) === true
  )
}

/** Of the computer's gh only one known to be signed out or missing counts: an unclear answer changes
 *  nothing. A team's bot never takes it, until its task is over and the chat is its person's. */
export async function botWorksAsApp(
  deps: Pick<BotGitHubSignInDeps, 'cloudFeatures' | 'onTeam' | 'ghSignIn'>,
  botId: string,
  taskOver = false
): Promise<boolean> {
  if (!mayWorkAsApp(deps)) {
    return false
  }
  if (!taskOver && deps.onTeam(botId)) {
    return true
  }
  const gh = await (deps.ghSignIn ?? readGhSignIn)()
  return gh === 'signed-out' || gh === 'missing'
}

/** Under whose name that bot works on GitHub; undefined where the page says what it did before. */
export async function gitHubWorksAs(
  deps: Parameters<typeof botWorksAsApp>[0] & { ghLogin?: typeof knownGhLogin },
  bot: Pick<Bot, 'id' | 'agent'>
): Promise<GitHubWorksAs | undefined> {
  if (deps.cloudFeatures()?.has(CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE) !== true) {
    return undefined
  }
  const gh = await (deps.ghSignIn ?? readGhSignIn)()
  if (deps.onTeam(bot.id)) {
    return takesAppSignIn(bot.agent) && mayWorkAsApp(deps)
      ? { kind: 'bot', canSignIn: false, ...(gh === 'missing' ? {} : { onTeam: true }) }
      : undefined
  }
  if (gh === 'signed-in') {
    const name = (deps.ghLogin ?? knownGhLogin)()
    return name ? { kind: 'account', name } : undefined
  }
  return takesAppSignIn(bot.agent) &&
    (await botWorksAsApp({ ...deps, ghSignIn: async () => gh }, bot.id))
    ? {
        kind: 'bot',
        canSignIn: gh === 'signed-out',
        ...((await hasGitLogin()) ? { pushesAsPerson: true } : {})
      }
    : undefined
}

/** Only these two are known to start their commands with it; others work as before. */
export function takesAppSignIn(agent: string): boolean {
  return agent === 'claude' || agent === 'codex'
}

export class BotGitHubSignIns {
  private readonly kept = new BoundedMap<string, { signIn: AppSignIn; until: number }>({
    maxEntries: 200
  })

  constructor(private readonly deps: BotGitHubSignInDeps) {}

  /** `taskOver`: a worker of the bot asks whose task has ended. */
  async signIn(
    bot: Pick<Bot, 'id'>,
    repository: string | null,
    taskOver = false
  ): Promise<BotGitHubSignIn> {
    const onTeam = !taskOver && this.deps.onTeam(bot.id)
    const never = onTeam ? { never: true as const } : {}
    if (onTeam && this.deps.cloudFeatures() === null) {
      return { as: 'nobody', message: UNKNOWN, ...never }
    }
    if (!(await botWorksAsApp(this.deps, bot.id, taskOver))) {
      return { as: 'computer' }
    }
    if (taskOver) {
      return { as: 'nobody', message: TASK_OVER }
    }
    if (repository === null) {
      return { as: 'nobody', message: NAME_ONE, ...never }
    }
    const account = this.deps.account()
    const key = JSON.stringify([account, bot.id, repository.toLowerCase()])
    const now = (this.deps.now ?? Date.now)()
    const kept = this.kept.get(key)
    if (kept && kept.until > now) {
      return kept.signIn
    }
    this.kept.delete(key)
    const answer = await this.askOfNewBot(bot.id, repository, account)
    // Somebody signed in to Orca as another account meanwhile: the answer may be for that one.
    if (this.deps.account() !== account) {
      return { as: 'nobody', message: refusalText('unavailable', repository, onTeam), ...never }
    }
    if (!answer.ok) {
      return answer.error === 'bot_own_name_off'
        ? { as: 'computer' }
        : { as: 'nobody', message: refusalText('unavailable', repository, onTeam) }
    }
    if (!answer.value.ok) {
      return { as: 'nobody', message: refusalText(answer.value.error, repository, onTeam) }
    }
    const { login, token, code, expiresAt } = answer.value
    const signIn: AppSignIn = { as: 'app', login, token, ...(code === 'write' ? {} : { code }) }
    const renewAt = Date.parse(expiresAt) - RENEW_BEFORE_MS
    const until = code === 'write' ? renewAt : Math.min(renewAt, now + KEEP_WITHOUT_CODE_MS)
    this.kept.set(key, { signIn, until })
    return signIn
  }

  /** Again only while the cloud doesn't know the bot yet; any other answer stands. */
  private async askOfNewBot(
    botId: string,
    repository: string,
    account: string | null
  ): ReturnType<BotGitHubSignInDeps['ask']> {
    let answer = await this.deps.ask(botId, repository)
    for (const ms of ASK_AGAIN_AFTER_MS) {
      if (answer.ok || answer.error !== 'unknown_bot') {
        break
      }
      await new Promise((resolve) => setTimeout(resolve, ms))
      if (this.deps.account() !== account) {
        break
      }
      answer = await this.deps.ask(botId, repository)
    }
    return answer
  }
}

// For the agent, which passes it on; each names what a person has to do.
function refusalText(error: string, repository: string, onTeam: boolean): string {
  const owner = repository.split('/')[0]
  const yourself = onTeam
    ? 'or connect an account to the bot on its GitHub page, under Connectors.'
    : 'or run `gh auth login` on this computer so that the bot works as you.'
  switch (error) {
    case 'not_installed':
      return `Orca isn't installed on ${repository}. Add it under Connectors › GitHub, ${yourself}`
    case 'owner_cannot_write':
      return `The bot's owner can't write to ${repository} on GitHub, so the bot can't either.`
    case 'code_write_missing':
      return `Orca may not change code in ${repository} yet. An owner of ${owner} has to allow it on GitHub, ${yourself}`
    default:
      return `Orca couldn't get a GitHub sign-in for ${repository} just now. Try again in a minute.`
  }
}
