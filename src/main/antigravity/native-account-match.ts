import {
  parseAntigravityNativeCredential,
  resolveCredentialEmail,
  type AntigravityNativeCredential
} from './native-credential-codec'
import type { StoredAntigravityAccount } from './native-account-store'

export type AntigravityLoginResolution =
  | { status: 'none' }
  | { status: 'ambiguous'; matches: StoredAntigravityAccount[]; strong: boolean }
  | { status: 'match'; account: StoredAntigravityAccount; strong: boolean }

export type AntigravityLoginResolver = (
  accounts: readonly StoredAntigravityAccount[],
  current: AntigravityNativeCredential
) => AntigravityLoginResolution

export type AntigravityStrongLoginMatcher = (
  account: StoredAntigravityAccount,
  current: AntigravityNativeCredential
) => boolean

/** Whether `current` strongly proves ownership of `account` (subject, refresh token, or exact contents). */
export function antigravityStrongLoginMatches(
  account: StoredAntigravityAccount,
  current: AntigravityNativeCredential,
  parseCredential = parseAntigravityNativeCredential
): boolean {
  if (current.identity && account.subject) {
    return account.subject === current.identity.subject && account.authMethod === current.authMethod
  }
  // agy's token refresh stores no id_token but keeps the grant's refresh token.
  if (
    current.refreshToken &&
    account.authMethod === current.authMethod &&
    parseCredential(account.credentials).refreshToken === current.refreshToken
  ) {
    return true
  }
  return account.credentials === current.contents
}

function antigravityEmailLoginMatches(
  account: StoredAntigravityAccount,
  current: AntigravityNativeCredential,
  parseCredential = parseAntigravityNativeCredential
): boolean {
  if (current.identity && account.subject) {
    return false
  }
  const currentEmail = current.identity ? current.identity.email : resolveCredentialEmail(current)
  const accountEmail =
    account.email ??
    (account.subject ? null : resolveCredentialEmail(parseCredential(account.credentials)))
  return Boolean(
    currentEmail &&
    accountEmail &&
    account.authMethod === current.authMethod &&
    accountEmail.toLowerCase() === currentEmail.toLowerCase()
  )
}

/** Resolves `current` across `accounts` with strong-match precedence and explicit ambiguity. */
export function resolveAntigravityLogin(
  accounts: readonly StoredAntigravityAccount[],
  current: AntigravityNativeCredential,
  parseCredential = parseAntigravityNativeCredential
): AntigravityLoginResolution {
  const strong = accounts.filter((account) =>
    antigravityStrongLoginMatches(account, current, parseCredential)
  )
  if (strong.length === 1) {
    return { status: 'match', account: strong[0], strong: true }
  }
  if (strong.length > 1) {
    return { status: 'ambiguous', matches: strong, strong: true }
  }
  const email = accounts.filter((account) =>
    antigravityEmailLoginMatches(account, current, parseCredential)
  )
  if (email.length === 1) {
    return { status: 'match', account: email[0], strong: false }
  }
  if (email.length > 1) {
    return { status: 'ambiguous', matches: email, strong: false }
  }
  return { status: 'none' }
}
