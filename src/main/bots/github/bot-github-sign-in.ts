// Whose GitHub sign-in a bot's git and gh use: the computer's own, and where it has none the Orca
// app's, one hour and one repository at a time. Sign-ins stay in memory and are never logged.
import type { Bot } from '#shared/bot-types'
import { BoundedMap } from '#shared/collections/bounded-map'
import type { BotSlackResult } from '#shared/connector-bot-slack-contract'
import type {
  BotGitHubSignIn,
  ConnectorGitHubBotSignIn
} from '#shared/bots/connectors/bot-github-sign-in'
import { CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE } from '#shared/connectors/connector-works-as'
import type { z } from 'zod'
import { readGhSignIn } from '../connectors/bot-local-sign-ins'

type CloudSignIn = z.infer<typeof ConnectorGitHubBotSignIn>
type KeptSignIn = Extract<CloudSignIn, { ok: true }>

// One is asked for again while it still has this long, so a push never starts on an ending one.
const RENEW_BEFORE_MS = 10 * 60_000

const NAME_ONE =
  'The bot signs in to GitHub for one repository at a time. Run this in its folder, or put GH_REPO=owner/name before the command.'

export type BotGitHubSignInDeps = {
  cloudFeatures: () => Promise<ReadonlySet<string> | null>
  /** Known to be off, without asking anybody. */
  isOff: () => boolean
  account: () => string | null
  onTeam: (botId: string) => boolean
  ask: (botId: string, repository: string) => Promise<BotSlackResult<CloudSignIn>>
  ghSignIn?: typeof readGhSignIn
  now?: () => number
}

/** Only a gh known to be signed out or missing counts: an unclear answer changes nothing. */
export async function botWorksAsApp(
  deps: Pick<BotGitHubSignInDeps, 'cloudFeatures' | 'isOff' | 'onTeam' | 'ghSignIn'>,
  botId: string
): Promise<boolean> {
  if (deps.isOff() || deps.onTeam(botId)) {
    return false
  }
  const gh = await (deps.ghSignIn ?? readGhSignIn)()
  return (
    (gh === 'signed-out' || gh === 'missing') &&
    // Last: a host without connectors has to connect to hear it.
    (await deps.cloudFeatures())?.has(CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE) === true
  )
}

export class BotGitHubSignIns {
  private readonly kept = new BoundedMap<string, KeptSignIn>({ maxEntries: 200 })

  constructor(private readonly deps: BotGitHubSignInDeps) {}

  async signIn(bot: Pick<Bot, 'id'>, repository: string | null): Promise<BotGitHubSignIn> {
    if (!(await botWorksAsApp(this.deps, bot.id))) {
      return { as: 'computer' }
    }
    if (repository === null) {
      return { as: 'nobody', message: NAME_ONE }
    }
    const key = JSON.stringify([this.deps.account(), bot.id, repository.toLowerCase()])
    const kept = this.kept.get(key)
    if (kept && Date.parse(kept.expiresAt) - RENEW_BEFORE_MS > (this.deps.now ?? Date.now)()) {
      return { as: 'app', login: kept.login, token: kept.token }
    }
    this.kept.delete(key)
    const answer = await this.deps.ask(bot.id, repository)
    if (!answer.ok) {
      return answer.error === 'bot_own_name_off'
        ? { as: 'computer' }
        : { as: 'nobody', message: refusalText('unavailable', repository) }
    }
    if (!answer.value.ok) {
      return { as: 'nobody', message: refusalText(answer.value.error, repository) }
    }
    this.kept.set(key, answer.value)
    return { as: 'app', login: answer.value.login, token: answer.value.token }
  }
}

// For the agent, which passes it on; each names what a person has to do.
function refusalText(error: string, repository: string): string {
  const owner = repository.split('/')[0]
  const yourself = 'or run `gh auth login` on this computer so that the bot works as you.'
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
