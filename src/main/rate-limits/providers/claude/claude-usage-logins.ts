import { createHash } from 'node:crypto'
import type { ClaudeOAuthCredentialReadResult } from './claude-oauth-credentials'

type LoginGeneration = {
  digest: string
  homes: Map<string, string | undefined>
  pending: number
  rejected?: { revoked: boolean }
}

// Only pending or rejected logins need tracking. Aliases share one rejection.
const homes = new Map<string, { digest: string; accountId: string | null }>()
const logins = new Map<string, LoginGeneration>()

let savedIds: Set<string> | undefined

function retireHome(home: string, digest: string): void {
  homes.delete(home)
  const login = logins.get(digest)
  login?.homes.delete(home)
  if (!login?.homes.size) {
    logins.delete(digest)
  }
}

export function pruneClaudeUsageLogins(accounts: readonly { id: string }[]): void {
  savedIds = new Set(accounts.map(({ id }) => id))
  for (const [home, { digest, accountId }] of homes) {
    if (accountId && !savedIds.has(accountId)) {
      retireHome(home, digest)
    }
  }
}

export function observeLogin(
  home: string,
  accountId: string | null,
  credentials: ClaudeOAuthCredentialReadResult
): LoginGeneration | null {
  // A credentials read can finish after the account was removed.
  if (accountId && savedIds && !savedIds.has(accountId)) {
    return null
  }
  if (credentials.unavailable && !credentials.token) {
    return null
  }
  const digest =
    credentials.token &&
    createHash('sha256')
      .update(credentials.token)
      .update(`:${credentials.accessTokenExpiresAt ?? Infinity}`)
      .digest('hex')
  const previous = homes.get(home)?.digest
  if (previous && previous !== digest) {
    retireHome(home, previous)
  }
  if (!digest) {
    return null
  }
  let login = logins.get(digest)
  if (!login || (previous === digest && login.homes.get(home) !== credentials.fileVersion)) {
    // A late 401 from the replaced file must not block its replacement.
    login = { digest, homes: login?.homes ?? new Map(), pending: 0 }
    logins.set(digest, login)
  }
  login.homes.set(home, credentials.fileVersion)
  homes.set(home, { digest, accountId })
  login.pending++
  return login
}

export function finishRead(login: LoginGeneration): void {
  login.pending--
  if (!login.pending && !login.rejected && logins.get(login.digest) === login) {
    logins.delete(login.digest)
    for (const home of login.homes.keys()) {
      homes.delete(home)
    }
  }
}

export function isCurrentLogin(login: LoginGeneration, home: string): boolean {
  return login.homes.has(home) && logins.get(login.digest) === login
}
