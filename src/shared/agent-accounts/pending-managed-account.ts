import { parseWslUncPath } from '../file-access/wsl-paths'
import type {
  ClaudeManagedAccount,
  ClaudeManagedAccountSummary,
  ClaudeRateLimitAccountsState
} from './managed-account-types'

export const CODEX_ACCOUNT_NEEDS_SIGN_IN_MESSAGE =
  'Sign in to this Codex account before selecting it.'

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
export type PendingCodexIdentity = {
  email: string
  workspaceAccountId?: string | null
  providerAccountId?: string | null
}

const UNVERIFIED = 'Sign-in finished, but Orca could not verify the account identity. Try again.'
const trimId = (v: string | null | undefined): string | null => v?.trim() || null
const trimUuid = (v: string | null | undefined): string | null => v?.trim().toLowerCase() || null

function normalizeEmail(value: string | null | undefined): string | null {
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
    normalizeEmail(expected.email) === normalizeEmail(current.email) &&
    trimUuid(expected.organizationUuid) === trimUuid(current.organizationUuid)
  )

export const isSamePendingCodexExpectation = (
  expected: PendingCodexIdentity,
  current: (PendingCodexIdentity & PendingManagedAccountCandidate) | undefined
): boolean =>
  Boolean(
    current &&
    isPendingManagedAccount(current) &&
    normalizeEmail(expected.email) === normalizeEmail(current.email) &&
    trimId(expected.workspaceAccountId) === trimId(current.workspaceAccountId) &&
    trimId(expected.providerAccountId) === trimId(current.providerAccountId)
  )

function assertEmailsMatch(
  expectedRaw: string | null | undefined,
  actualRaw: string | null | undefined
): string {
  const [expected, actual] = [normalizeEmail(expectedRaw), normalizeEmail(actualRaw)]
  if (!expected || !actual) {
    throw new PendingAccountSignInError('unverified', UNVERIFIED)
  }
  if (expected !== actual) {
    throw new PendingAccountSignInError(
      'identityMismatch',
      `You signed in as ${actual}, but this account is ${expected}. Sign in as ${expected}.`
    )
  }
  return actual
}

function assertScopeMatch(
  expected: string | null,
  actual: string | null,
  email: string,
  noun: 'organization' | 'workspace'
): void {
  if (!expected) {
    return
  }
  if (!actual) {
    throw new PendingAccountSignInError('unverified', UNVERIFIED)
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
  const email = assertEmailsMatch(expected.email, actual?.email)
  const expectedOrg = trimUuid(expected.organizationUuid)
  if (!expectedOrg) {
    throw new PendingAccountSignInError('unverified', UNVERIFIED)
  }
  assertScopeMatch(expectedOrg, trimUuid(actual?.organizationUuid), email, 'organization')
}

export function assertPendingCodexLoginMatches(
  expected: PendingCodexIdentity,
  actual: {
    email?: string | null
    workspaceAccountId?: string | null
    providerAccountId?: string | null
  } | null
): void {
  const email = assertEmailsMatch(expected.email, actual?.email)
  const [expectedWs, expectedProv] = [
    trimId(expected.workspaceAccountId),
    trimId(expected.providerAccountId)
  ]
  if (!expectedWs && !expectedProv) {
    throw new PendingAccountSignInError('unverified', UNVERIFIED)
  }
  const [ws, prov] = [trimId(actual?.workspaceAccountId), trimId(actual?.providerAccountId)]
  assertScopeMatch(expectedWs, ws ?? prov, email, 'workspace')
  assertScopeMatch(expectedProv, prov ?? ws, email, 'workspace')
}

export function parseAndVerifyPendingCodexAuth<
  T extends {
    email: string | null
    workspaceAccountId: string | null
    providerAccountId: string | null
  }
>(
  account: PendingCodexIdentity,
  sourceAuthContents: string,
  isSubscription: (parsed: unknown) => boolean,
  hasSubscription: (contents: string) => boolean,
  readIdentity: (contents: string) => T | null
): T {
  let parsed: unknown
  try {
    parsed = JSON.parse(sourceAuthContents)
  } catch {
    throw new PendingAccountSignInError('unverified', UNVERIFIED)
  }
  if (!isSubscription(parsed) || !hasSubscription(sourceAuthContents)) {
    throw new PendingAccountSignInError('unverified', UNVERIFIED)
  }
  const identity = readIdentity(sourceAuthContents)
  assertPendingCodexLoginMatches(account, identity)
  return identity!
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
