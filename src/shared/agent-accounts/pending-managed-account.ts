import { parseWslUncPath } from '../file-access/wsl-paths'
import type {
  ClaudeManagedAccount,
  ClaudeManagedAccountSummary,
  ClaudeRateLimitAccountsState
} from './managed-account-types'

export type PendingManagedAccountCandidate = {
  lastAuthenticatedAt: number
  signedOutAt?: number
  managedAuthRuntime?: 'host' | 'wsl'
  managedHomeRuntime?: 'host' | 'wsl'
  managedHomePath?: string
}

/** A host Claude or Codex record created without a verified login (`lastAuthenticatedAt === 0` and `signedOutAt` set). */
export function isPendingManagedAccount(account: PendingManagedAccountCandidate): boolean {
  if (
    (account.managedAuthRuntime ?? account.managedHomeRuntime) === 'wsl' ||
    (account.managedHomePath !== undefined && parseWslUncPath(account.managedHomePath) !== null)
  ) {
    return false
  }
  return (
    account.lastAuthenticatedAt === 0 &&
    typeof account.signedOutAt === 'number' &&
    Number.isFinite(account.signedOutAt) &&
    account.signedOutAt > 0
  )
}

export type PendingAccountSignInErrorCode = 'identityMismatch' | 'unverified'

export class PendingAccountSignInError extends Error {
  constructor(
    readonly errorCode: PendingAccountSignInErrorCode,
    message: string
  ) {
    super(message)
  }
}

export type PendingClaudeIdentity = { email: string; organizationUuid?: string | null }

export const PENDING_ACCOUNT_UNVERIFIED_MESSAGE =
  'Sign-in finished, but Orca could not verify the account identity. Try again.'
const trimUuid = (v: string | null | undefined): string | null => v?.trim().toLowerCase() || null

export function normalizePendingAccountEmail(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  if (!trimmed || trimmed.length > 254 || !trimmed.includes('@')) {
    return null
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) {
      return null
    }
  }
  return trimmed.toLowerCase()
}

export const isSamePendingClaudeExpectation = (
  expected: PendingClaudeIdentity,
  current: (PendingClaudeIdentity & PendingManagedAccountCandidate) | undefined
): boolean =>
  Boolean(
    current &&
    isPendingManagedAccount(current) &&
    normalizePendingAccountEmail(expected.email) === normalizePendingAccountEmail(current.email) &&
    trimUuid(expected.organizationUuid) === trimUuid(current.organizationUuid)
  )

export function assertPendingEmailsMatch(
  expectedRaw: string | null | undefined,
  actualRaw: string | null | undefined
): string {
  const [expected, actual] = [
    normalizePendingAccountEmail(expectedRaw),
    normalizePendingAccountEmail(actualRaw)
  ]
  if (!expected || !actual) {
    throw new PendingAccountSignInError('unverified', PENDING_ACCOUNT_UNVERIFIED_MESSAGE)
  }
  if (expected !== actual) {
    throw new PendingAccountSignInError(
      'identityMismatch',
      `You signed in as ${actual}, but this account is ${expected}. Sign in as ${expected}.`
    )
  }
  return actual
}

export function assertPendingScopeMatch(
  expected: string | null,
  actual: string | null,
  email: string,
  noun: 'organization' | 'workspace'
): void {
  if (!expected) {
    return
  }
  if (!actual) {
    throw new PendingAccountSignInError('unverified', PENDING_ACCOUNT_UNVERIFIED_MESSAGE)
  }
  if (expected !== actual) {
    throw new PendingAccountSignInError(
      'identityMismatch',
      `You signed in as ${email} in a different ${noun}. Sign in to the expected ${noun} for ${email}.`
    )
  }
}

export function assertPendingClaudeLoginMatches(
  expected: PendingClaudeIdentity,
  actual: { email?: string | null; organizationUuid?: string | null } | null
): void {
  const email = assertPendingEmailsMatch(expected.email, actual?.email)
  const expectedOrg = trimUuid(expected.organizationUuid)
  if (!expectedOrg) {
    throw new PendingAccountSignInError('unverified', PENDING_ACCOUNT_UNVERIFIED_MESSAGE)
  }
  assertPendingScopeMatch(expectedOrg, trimUuid(actual?.organizationUuid), email, 'organization')
}

export function isPendingClaudeAccountHome(
  accounts: readonly ClaudeManagedAccount[],
  candidateHome: string,
  accountHome: (accountId: string) => string,
  normalizePath: (path: string) => string
): boolean {
  const target = normalizePath(candidateHome)
  return accounts.some((a) => {
    try {
      return isPendingManagedAccount(a) && normalizePath(accountHome(a.id)) === target
    } catch {
      return false
    }
  })
}

export function buildClaudeMetadataSnapshot(
  accounts: readonly ClaudeManagedAccount[],
  selection: NonNullable<ClaudeRateLimitAccountsState['activeAccountIdsByRuntime']>,
  savedSummary: (account: ClaudeManagedAccount) => ClaudeManagedAccountSummary,
  accountHome: (accountId: string) => string
): ClaudeRateLimitAccountsState {
  const summaries = accounts
    .map((account): ClaudeManagedAccountSummary => ({
      ...savedSummary(account),
      ...(account.managedAuthRuntime === 'wsl' ? {} : { home: accountHome(account.id) }),
      ...(isPendingManagedAccount(account) ? { needsSignIn: true as const } : {})
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt)
  return {
    accounts: summaries,
    activeAccountId: selection.host,
    activeAccountIdsByRuntime: selection
  }
}
