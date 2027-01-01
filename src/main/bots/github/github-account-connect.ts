// Connecting a GitHub account to a bot: the person types a code on GitHub's page, sees who signed in,
// and only then does the bot work as that account.
import { randomUUID } from 'node:crypto'
import { BoundedMap } from '#shared/collections/bounded-map'
import type {
  BotGitHubConnectStart,
  BotGitHubConnectState,
  BotGitHubConnectUsed
} from '#shared/bots/connectors/bot-github-connect'
import {
  askGitHubDeviceCode,
  askGitHubTokens,
  gitHubUserOf,
  type GitHubDeviceCode,
  type GitHubHttp,
  type GitHubTokens
} from './github-account-client'
import type { GitHubAccounts, GitHubAccountUser } from './github-accounts'

const CONFIRM_WITHIN_MS = 15 * 60_000

type Connecting = {
  botId: string
  code: GitHubDeviceCode
  /** GitHub lengthens the wait for whoever asks sooner. */
  askAgainAt: number
  tokens?: GitHubTokens
  user?: GitHubAccountUser
  asking?: Promise<BotGitHubConnectState>
}

export class GitHubAccountConnects {
  private readonly open = new Map<string, Connecting>()
  // Each bot's last one, from before GitHub gave its code; only that one may still connect.
  private readonly latest = new Map<string, string>()
  // For whoever lost the answer to a yes.
  private readonly used = new BoundedMap<string, Promise<BotGitHubConnectUsed>>({ maxEntries: 50 })

  constructor(
    private readonly http: GitHubHttp,
    private readonly accounts: Pick<GitHubAccounts, 'connect'>,
    private readonly mayConnect: (botId: string) => boolean
  ) {}

  private now(): number {
    return (this.http.now ?? Date.now)()
  }

  async start(botId: string): Promise<BotGitHubConnectStart> {
    this.drop(botId)
    const connectId = randomUUID()
    this.latest.set(botId, connectId)
    const code = await askGitHubDeviceCode(this.http)
    if (!this.isWanted(botId, connectId)) {
      throw new Error('This GitHub sign-in was ended.')
    }
    this.open.set(connectId, { botId, code, askAgainAt: this.now() + code.intervalMs })
    return {
      connectId,
      userCode: code.userCode,
      expiresInMs: code.expiresAt - this.now()
    }
  }

  async state(connectId: string): Promise<BotGitHubConnectState> {
    const used = await this.used.get(connectId)
    if (used) {
      return used.connected
        ? { kind: 'connected' }
        : { kind: 'ended', reason: used.reason ?? 'expired' }
    }
    const one = this.open.get(connectId)
    if (!one || this.now() >= one.code.expiresAt || !this.isWanted(one.botId, connectId)) {
      this.cancel(connectId)
      return { kind: 'ended', reason: 'expired' }
    }
    one.asking ??= this.ask(connectId, one).finally(() => delete one.asking)
    return await one.asking
  }

  private async ask(connectId: string, one: Connecting): Promise<BotGitHubConnectState> {
    const { code } = one
    if (one.user) {
      return { kind: 'signed-in', login: one.user.login }
    }
    if (this.now() < one.askAgainAt) {
      return { kind: 'waiting' }
    }
    if (!one.tokens) {
      // GitHub out of reach for a moment doesn't end the code.
      const answer = await askGitHubTokens(this.http, code.deviceCode).catch(() => null)
      if (answer?.kind === 'refused') {
        this.open.delete(connectId)
        return { kind: 'ended', reason: endedBy(answer.error) }
      }
      if (answer?.kind !== 'tokens') {
        code.intervalMs = answer?.intervalMs ?? code.intervalMs
        one.askAgainAt = this.now() + code.intervalMs
        return { kind: 'waiting' }
      }
      one.tokens = answer.tokens
      // From here the person has as long again to say yes.
      code.expiresAt = this.now() + CONFIRM_WITHIN_MS
    }
    one.askAgainAt = this.now() + code.intervalMs
    const user = await gitHubUserOf(this.http, one.tokens.token).catch(() => undefined)
    if (user === null) {
      this.cancel(connectId)
      return { kind: 'ended', reason: 'failed' }
    }
    one.user = user
    return user ? { kind: 'signed-in', login: user.login } : { kind: 'waiting' }
  }

  /** The person said yes to the account they saw. */
  use(connectId: string): Promise<BotGitHubConnectUsed> {
    const answer = this.used.get(connectId) ?? this.save(connectId)
    if (this.open.has(connectId)) {
      this.used.set(connectId, answer)
    }
    return answer
  }

  private async save(connectId: string): Promise<BotGitHubConnectUsed> {
    const one = this.open.get(connectId)
    if (!one?.tokens || !one.user || this.now() >= one.code.expiresAt) {
      return { connected: false, reason: 'expired' }
    }
    let reason: BotGitHubConnectUsed['reason'] = 'expired'
    const connected = await this.accounts
      .connect(one.botId, one.user, one.tokens, () => this.isWanted(one.botId, connectId))
      .catch((error: unknown) => {
        console.warn("[bots] a GitHub account couldn't be saved", error)
        reason = 'notSaved'
        return false
      })
    this.cancel(connectId)
    return connected ? { connected } : { connected, reason }
  }

  cancel(connectId: string): void {
    const botId = this.open.get(connectId)?.botId
    this.open.delete(connectId)
    if (botId && this.latest.get(botId) === connectId) {
      this.latest.delete(botId)
    }
  }

  /** The bot's own, or every bot's: nothing that still runs connects an account any more. */
  drop(botId?: string): void {
    for (const [id, one] of this.open) {
      if (botId === undefined || one.botId === botId) {
        this.open.delete(id)
      }
    }
    if (botId === undefined) {
      this.latest.clear()
    } else {
      this.latest.delete(botId)
    }
  }

  private isWanted(botId: string, connectId: string): boolean {
    return this.latest.get(botId) === connectId && this.mayConnect(botId)
  }
}

function endedBy(error: string): 'expired' | 'denied' | 'failed' {
  return error === 'expired_token' ? 'expired' : error === 'access_denied' ? 'denied' : 'failed'
}
