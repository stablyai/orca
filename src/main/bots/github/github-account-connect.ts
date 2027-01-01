// Connecting a GitHub account to a bot: the person types a code on GitHub's page, sees who signed in,
// and only then does the bot work as that account.
import { randomUUID } from 'node:crypto'
import type {
  BotGitHubConnectStart,
  BotGitHubConnectState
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

  constructor(
    private readonly http: GitHubHttp,
    private readonly accounts: Pick<GitHubAccounts, 'connect'>
  ) {}

  private now(): number {
    return (this.http.now ?? Date.now)()
  }

  async start(botId: string): Promise<BotGitHubConnectStart> {
    const code = await askGitHubDeviceCode(this.http)
    for (const [id, one] of this.open) {
      if (one.botId === botId || one.code.expiresAt <= this.now()) {
        this.open.delete(id)
      }
    }
    const connectId = randomUUID()
    this.open.set(connectId, { botId, code, askAgainAt: this.now() + code.intervalMs })
    return {
      connectId,
      userCode: code.userCode,
      page: code.page,
      intervalMs: code.intervalMs,
      expiresAt: code.expiresAt
    }
  }

  async state(connectId: string): Promise<BotGitHubConnectState> {
    const one = this.open.get(connectId)
    if (!one) {
      return { kind: 'ended', reason: 'expired' }
    }
    one.asking ??= this.ask(connectId, one).finally(() => delete one.asking)
    return await one.asking
  }

  private async ask(connectId: string, one: Connecting): Promise<BotGitHubConnectState> {
    const { code } = one
    if (!one.tokens) {
      if (this.now() >= code.expiresAt) {
        this.open.delete(connectId)
        return { kind: 'ended', reason: 'expired' }
      }
      if (this.now() < one.askAgainAt) {
        return { kind: 'waiting' }
      }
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
    }
    one.user ??= (await gitHubUserOf(this.http, one.tokens.token).catch(() => null)) ?? undefined
    return one.user ? { kind: 'signed-in', login: one.user.login } : { kind: 'waiting' }
  }

  /** The person said yes to the account they saw; false once there is none to take. */
  async use(connectId: string): Promise<boolean> {
    const one = this.open.get(connectId)
    if (!one?.tokens || !one.user) {
      return false
    }
    await this.accounts.connect(one.botId, one.user, one.tokens)
    this.open.delete(connectId)
    return true
  }

  cancel(connectId: string): void {
    this.open.delete(connectId)
  }
}

function endedBy(error: string): 'expired' | 'denied' | 'failed' {
  return error === 'expired_token' ? 'expired' : error === 'access_denied' ? 'denied' : 'failed'
}
