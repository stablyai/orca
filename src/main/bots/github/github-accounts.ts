// The GitHub accounts people connected to bots on this computer: each bot has its own sign-in, in an
// encrypted file of its own that only Orca reads. gh's own sign-ins are never touched.
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import * as z from 'zod'
import { isFileMissing } from '#shared/errors/errno-code'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { CredentialRecordFile } from '../../credentials/credential-record-file'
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

const FILE_END = '.enc'
const RECORD = 'account'

export class GitHubAccounts {
  // Only this writes the files, so it holds once they were read; null for one that can't be read.
  private readonly known = new Map<string, ConnectedGitHubAccount | null>()
  private listed: Promise<void> | undefined
  /** Counts each time a bot gets another account or none, as far as read. */
  revision = 0
  private isRead = false
  private readonly looked = new Map<string, { token: string; at: number }>()

  constructor(
    private readonly http: GitHubHttp,
    private readonly folder = join(connectorStateFolder('github'), 'accounts')
  ) {}

  private now(): number {
    return (this.http.now ?? Date.now)()
  }

  private file(botId: string): CredentialRecordFile<Account> {
    const name = `${encodeURIComponent(botId)}${FILE_END}`
    return new CredentialRecordFile(join(this.folder, name), 'GitHub', 'accounts', Account)
  }

  private async read(botId: string): Promise<Account | undefined> {
    const account = (await this.file(botId).read())[RECORD]
    this.note(botId, account)
    return account
  }

  private async write(
    botId: string,
    account: Account | undefined,
    shouldPublish?: () => boolean
  ): Promise<boolean> {
    const isWritten = await this.file(botId).writeIf(
      account ? { [RECORD]: account } : {},
      shouldPublish
    )
    if (isWritten) {
      this.note(botId, account)
    }
    return isWritten
  }

  private note(botId: string, account: Account | undefined): void {
    const before = this.known.get(botId)
    // Null is one that couldn't be read, which isn't none.
    if (before === null || before?.userId !== account?.userId) {
      this.revision++
    }
    if (account) {
      const { userId, login, stopped } = account
      this.known.set(botId, { userId, login, stopped: stopped === true })
    } else {
      this.known.delete(botId)
      this.looked.delete(botId)
    }
  }

  /** The bot works as this account from now on. `isWanted` is asked last before it is saved; false
   *  where it no longer was. */
  connect(
    botId: string,
    user: GitHubAccountUser,
    tokens: GitHubTokens,
    isWanted: () => boolean
  ): Promise<boolean> {
    return this.file(botId).serialized(() => this.write(botId, { ...user, ...tokens }, isWanted))
  }

  async disconnect(botId: string, login?: string): Promise<void> {
    await this.file(botId).serialized(async () => {
      if (login === undefined || (await this.read(botId))?.login === login) {
        await this.write(botId, undefined)
      }
    })
  }

  private async list(): Promise<void> {
    const names = await readdir(this.folder).catch((error: unknown) => {
      if (isFileMissing(error)) {
        return []
      }
      throw error
    })
    for (const name of names.filter((one) => one.endsWith(FILE_END))) {
      const botId = decodeURIComponent(name.slice(0, -FILE_END.length))
      this.known.set(botId, this.known.get(botId) ?? null)
    }
  }

  /** The account each bot works as; null where one is saved that can't be read just now, and no entry
   *  for a bot without one. */
  async byBot(): Promise<ReadonlyMap<string, ConnectedGitHubAccount | null>> {
    this.listed ??= this.list().catch((error: unknown) => {
      this.listed = undefined
      throw error
    })
    await this.listed
    const unread = [...this.known].flatMap(([botId, account]) => (account ? [] : [botId]))
    await Promise.all(
      unread.map((botId) =>
        this.file(botId)
          .serialized(() => this.read(botId))
          .catch(() => undefined)
      )
    )
    this.isRead = true
    return this.known
  }

  /** For whoever can't wait; undefined until they were read once, which this starts. */
  knownByBot(): ReadonlyMap<string, ConnectedGitHubAccount | null> | undefined {
    if (!this.isRead) {
      void this.byBot().catch(() => undefined)
      return undefined
    }
    return this.known
  }

  /** The bot's sign-in, lasting a while still; null for a bot without an account. One at a time: GitHub
   *  takes each renewal once, so two commands must never renew the same one. */
  signIn(botId: string): Promise<GitHubAccountSignIn | null> {
    return this.file(botId).serialized(async () => {
      const account = await this.read(botId)
      if (!account) {
        return null
      }
      const { userId, login } = account
      if (account.stopped) {
        return { kind: 'stopped', login }
      }
      const keep = (kept: Account) => this.write(botId, kept)
      if (!account.expiresAt || account.expiresAt - RENEW_BEFORE_MS > this.now()) {
        if (await this.isStillTaken(botId, account.token)) {
          return { kind: 'signed-in', login, token: account.token }
        }
        await keep({ ...account, stopped: true })
        return { kind: 'stopped', login }
      }
      const answer = account.refreshToken
        ? await renewGitHubTokens(this.http, account.refreshToken).catch(() => null)
        : { kind: 'refused' as const, error: 'bad_refresh_token' }
      if (answer?.kind === 'tokens') {
        await keep({ userId, login, ...answer.tokens })
        return { kind: 'signed-in', login, token: answer.tokens.token }
      }
      if (account.expiresAt > this.now()) {
        // A renewal whose answer was lost has ended this one too, so only GitHub can say.
        const user = await this.look(botId, account.token)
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
  private async isStillTaken(botId: string, token: string): Promise<boolean> {
    const last = this.looked.get(botId)
    if (last?.token === token && this.now() - last.at < LOOK_EVERY_MS) {
      return true
    }
    return (await this.look(botId, token)) !== null
  }

  /** Null when GitHub takes it no longer, undefined when GitHub couldn't be asked. */
  private async look(botId: string, token: string) {
    const user = await gitHubUserOf(this.http, token).catch(() => undefined)
    if (user) {
      this.looked.set(botId, { token, at: this.now() })
    }
    return user
  }
}
