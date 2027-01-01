// The GitHub accounts people connected for bots on this computer: one sign-in each, whichever bots use
// it, in one encrypted file that only Orca reads. gh's own sign-ins are never touched.
import { join } from 'node:path'
import * as z from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { CredentialRecordFile } from '../../credentials/credential-record-file'
import { CredentialDecryptionError } from '../../credentials/integration-credential-file'
import { connectorStateFolder } from '../core/profile-state-root'
import {
  gitHubUserOf,
  renewGitHubTokens,
  type GitHubHttp,
  type GitHubTokens
} from './github-account-client'

// A push never starts on a sign-in that is about to end.
const RENEW_BEFORE_MS = 10 * 60_000
const LOOK_EVERY_MS = 10 * 60_000

const Account = lazyZodSchema(() =>
  z.object({
    userId: z.string().regex(/^\d+$/),
    login: z.string().min(1),
    /** The bots that work as it; one nobody uses isn't kept. */
    botIds: z.array(z.string().min(1)),
    token: z.string().min(1),
    expiresAt: z.number().optional(),
    refreshToken: z.string().min(1).optional(),
    /** GitHub took it no longer; it waits for the person to sign in again. */
    stopped: z.literal(true).optional()
  })
)
type Account = z.infer<typeof Account>

export type ConnectedGitHubAccount = { userId: string; login: string; stopped: boolean }

export type GitHubAccountUser = Pick<ConnectedGitHubAccount, 'userId' | 'login'>

export type GitHubAccountSignIn =
  | { kind: 'signed-in'; login: string; token: string }
  | { kind: 'stopped'; login: string }
  /** GitHub couldn't be asked; the sign-in may be fine. */
  | { kind: 'unreachable'; login: string }

export function gitHubAccountsPath(userDataPath?: string): string {
  return join(connectorStateFolder('github', userDataPath), 'accounts.enc')
}

const accountOf = (accounts: Record<string, Account>, botId: string): Account | undefined =>
  Object.values(accounts).find(({ botIds }) => botIds.includes(botId))

const without = (accounts: Record<string, Account>, botId: string): Record<string, Account> =>
  Object.fromEntries(
    Object.entries(accounts).flatMap(([userId, account]) => {
      const botIds = account.botIds.filter((id) => id !== botId)
      return botIds.length > 0 ? [[userId, { ...account, botIds }]] : []
    })
  )

export class GitHubAccounts {
  private readonly file: CredentialRecordFile<Account>
  // Only this writes the file, so it holds once it was read.
  private known: Map<string, ConnectedGitHubAccount> | undefined
  private readonly looked = new Map<string, { token: string; at: number }>()

  constructor(
    path: string,
    private readonly http: GitHubHttp
  ) {
    this.file = new CredentialRecordFile(path, 'GitHub', 'accounts', Account)
  }

  private now(): number {
    return (this.http.now ?? Date.now)()
  }

  private async read(): Promise<Record<string, Account>> {
    const accounts = await this.file.read()
    this.note(accounts)
    return accounts
  }

  private async write(accounts: Record<string, Account>): Promise<void> {
    await this.file.write(accounts)
    this.note(accounts)
  }

  private note(accounts: Record<string, Account>): void {
    for (const userId of this.looked.keys()) {
      if (!accounts[userId]) {
        this.looked.delete(userId)
      }
    }
    this.known = new Map(
      Object.values(accounts).flatMap(({ userId, login, stopped, botIds }) =>
        botIds.map((botId) => [botId, { userId, login, stopped: stopped === true }] as const)
      )
    )
  }

  /** The bot works as this account from now on. Its sign-in takes the place of an older one.
   *  `isWanted` is asked as it is saved; false where it no longer was. */
  connect(
    botId: string,
    user: GitHubAccountUser,
    tokens: GitHubTokens,
    isWanted: () => boolean
  ): Promise<boolean> {
    return this.file.serialized(async () => {
      // A file that can't be opened any more holds nothing worth keeping from a new sign-in.
      const accounts = await this.read().catch((error: unknown) => {
        if (error instanceof CredentialDecryptionError) {
          return {}
        }
        throw error
      })
      const others = without(accounts, botId)
      if (!isWanted()) {
        return false
      }
      const botIds = [...(others[user.userId]?.botIds ?? []), botId]
      await this.write({ ...others, [user.userId]: { ...user, ...tokens, botIds } })
      return true
    })
  }

  disconnect(botId: string): Promise<void> {
    return this.file.serialized(async () => {
      const accounts = await this.read()
      if (accountOf(accounts, botId)) {
        await this.write(without(accounts, botId))
      }
    })
  }

  /** The account each bot works as; no entry for a bot without one. */
  async byBot(): Promise<ReadonlyMap<string, ConnectedGitHubAccount>> {
    return this.known ?? (await this.file.serialized(() => this.read()), this.known ?? new Map())
  }

  /** For whoever can't wait; undefined until it was read once, which this starts. */
  knownByBot(): ReadonlyMap<string, ConnectedGitHubAccount> | undefined {
    if (!this.known) {
      void this.byBot().catch(() => undefined)
    }
    return this.known
  }

  /** The bot's sign-in, lasting a while still; null for a bot without an account. One at a time: GitHub
   *  takes each renewal once, so two bots must never renew the same one. */
  signIn(botId: string): Promise<GitHubAccountSignIn | null> {
    return this.file.serialized(async () => {
      const accounts = await this.read()
      const account = accountOf(accounts, botId)
      if (!account) {
        return null
      }
      const { userId, login, botIds } = account
      if (account.stopped) {
        return { kind: 'stopped', login }
      }
      const keep = (kept: Account) => this.write({ ...accounts, [userId]: kept })
      if (!account.expiresAt || account.expiresAt - RENEW_BEFORE_MS > this.now()) {
        if (await this.isStillTaken(account)) {
          return { kind: 'signed-in', login, token: account.token }
        }
        await keep({ ...account, stopped: true })
        return { kind: 'stopped', login }
      }
      const answer = account.refreshToken
        ? await renewGitHubTokens(this.http, account.refreshToken).catch(() => null)
        : { kind: 'refused' as const, error: 'bad_refresh_token' }
      if (answer?.kind === 'tokens') {
        await keep({ userId, login, botIds, ...answer.tokens })
        return { kind: 'signed-in', login, token: answer.tokens.token }
      }
      if (account.expiresAt > this.now()) {
        // A renewal whose answer was lost has ended this one too, so only GitHub can say.
        const user = await this.look(account)
        if (user !== null) {
          return user
            ? { kind: 'signed-in', login, token: account.token }
            : { kind: 'unreachable', login }
        }
      } else if (answer?.kind !== 'refused' || answer.error !== 'bad_refresh_token') {
        // Any other word may be GitHub's trouble or ours, which passes.
        return { kind: 'unreachable', login }
      }
      await keep({ ...account, stopped: true })
      return { kind: 'stopped', login }
    })
  }

  /** A person can take the sign-in back on GitHub at any time. GitHub being away says nothing. */
  private async isStillTaken({ userId, token }: Account): Promise<boolean> {
    const last = this.looked.get(userId)
    if (last?.token === token && this.now() - last.at < LOOK_EVERY_MS) {
      return true
    }
    return (await this.look({ userId, token })) !== null
  }

  /** Null when GitHub takes it no longer, undefined when GitHub couldn't be asked. */
  private async look({ userId, token }: Pick<Account, 'userId' | 'token'>) {
    const user = await gitHubUserOf(this.http, token).catch(() => undefined)
    if (user) {
      this.looked.set(userId, { token, at: this.now() })
    }
    return user
  }
}
