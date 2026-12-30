import type { ProviderRateLimits } from '../../agent-usage/rate-limits/rate-limit-types'

/** The first agy that keeps a saved account's login apart from the computer's own. Older Mac builds
 *  can still read the Keychain even when agy is asked to use files. */
export function savedAgyMinimum(platform: string | null | undefined): string {
  return platform === 'darwin' ? '1.6.5' : '1.5.16'
}

/** Stands for the computer's own login where rows need an id; the host is sent null. */
export const ANTIGRAVITY_CLI_LOGIN_ID = 'antigravity-system-default'

type Login = {
  email?: string | null
  subject?: string | null
  authMethod?: string
  unread?: true
}

export type AntigravityCliLogin<L extends Login = Login> = {
  /** Null while the computer is signed out; undefined when its login couldn't be read. */
  login: L | null | undefined
  active: boolean
  /** The saved account it also is; null for none, undefined while whose login it is isn't known. */
  savedId: string | null | undefined
}

export function antigravityCliLogin<L extends Login>(
  state: {
    accounts: readonly (Login & { id: string })[]
    selectedAccountId: string | null
    systemDefault?: L | null
    signedOutAccountIds?: readonly string[]
  } | null
): AntigravityCliLogin<L> | null {
  // Only hosts that keep each saved login apart name the signed-out ones.
  if (state?.signedOutAccountIds === undefined) {
    return null
  }
  const { systemDefault: login, selectedAccountId, accounts } = state
  const active = selectedAccountId === null
  if (login === null && !active) {
    return null
  }
  const known = login && !login.unread && (login.subject || login.email)
  const email = login?.email?.toLowerCase()
  const savedId = known
    ? (accounts.find(
        (account) =>
          // One address can hold a personal and a business sign-in.
          account.authMethod === login.authMethod &&
          (login.subject && account.subject
            ? account.subject === login.subject
            : Boolean(email) && account.email?.toLowerCase() === email)
      )?.id ?? null)
    : undefined
  return { login, active, savedId }
}

/** Its usage: the live reading while in use, else its own last one or that of the same saved account. */
export function antigravityCliLoginUsage<R extends Pick<ProviderRateLimits, 'usageMetadata'>>(
  cli: AntigravityCliLogin,
  live: R | null | undefined,
  lastRead: R | null | undefined,
  savedReading: (accountId: string) => R | null | undefined
): R | null {
  if (cli.active) {
    return live ?? null
  }
  const own =
    lastRead && lastRead.usageMetadata?.account?.email === cli.login?.email ? lastRead : null
  return own ?? (cli.savedId ? (savedReading(cli.savedId) ?? null) : null)
}
