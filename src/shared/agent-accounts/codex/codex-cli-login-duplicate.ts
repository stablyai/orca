import { normalizeCodexAccountEmail } from '../codex-account-display-label'
import type {
  CodexManagedAccountSummary,
  CodexSystemDefaultIdentity
} from '../managed-account-types'
import type { ProviderRateLimits } from '../../agent-usage/rate-limits/rate-limit-types'
import { readingNeedsSignIn } from '../../agent-usage/rate-limits/usage-sign-out'
import { isCodexUsageSignInRequired } from './codex-auth-errors'

type CodexDuplicateCandidateAccount = Pick<
  CodexManagedAccountSummary,
  'id' | 'email' | 'managedHomeRuntime' | 'providerAccountId' | 'workspaceAccountId'
>

type CodexCliLoginDuplicateOptions<T extends CodexDuplicateCandidateAccount> = {
  runtime: 'host' | 'wsl'
  systemDefault: CodexSystemDefaultIdentity | undefined
  accounts: readonly T[]
  activeAccountId?: string | null
  /** True when the CLI login is signed out or has an auth error that must stay visible. */
  systemDefaultNeedsSignIn?: boolean
}

type CodexCliLoginDuplicateDisplay<T extends CodexDuplicateCandidateAccount> = {
  /** The saved host account confirmed to share the same Codex identity, or null. */
  duplicateAccount: T | null
  /** True when the duplicate CLI login row should be omitted from the list. */
  hideSystemDefaultRow: boolean
  /** Saved account ID that absorbs the hidden CLI login row's label, or null. */
  mergedIntoSavedAccountId: string | null
}

function normalizeIdentityId(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

function workspaceIdsCompatible(
  systemProviderId: string,
  systemWorkspaceId: string | null,
  accountProviderId: string,
  accountWorkspaceId: string | null
): boolean {
  if (systemWorkspaceId && accountWorkspaceId) {
    return systemWorkspaceId === accountWorkspaceId
  }
  // Refuse to guess when either side names a workspace distinct from its providerAccountId.
  if (systemWorkspaceId && systemWorkspaceId !== systemProviderId) {
    return false
  }
  if (accountWorkspaceId && accountWorkspaceId !== accountProviderId) {
    return false
  }
  return true
}

/** True when a Codex usage reading proves the CLI login is signed out or missing credentials. */
export function codexCliReadingIndicatesSignOut(
  reading: ProviderRateLimits | null | undefined,
  options: { includeStaleToken?: boolean } = {}
): boolean {
  if (!reading || reading.provider !== 'codex') {
    return false
  }
  if (
    reading.status === 'unavailable' &&
    reading.usageMetadata?.failureKind === 'missing-credentials'
  ) {
    return true
  }
  if (options.includeStaleToken) {
    return reading.status === 'error' && isCodexUsageSignInRequired(reading)
  }
  return readingNeedsSignIn(reading)
}

/** Returns the saved host Codex account proven to match the CLI login, or null when unconfirmed. */
export function findDuplicateSavedCodexAccount<T extends CodexDuplicateCandidateAccount>(
  options: CodexCliLoginDuplicateOptions<T>
): T | null {
  if (options.runtime !== 'host' || options.systemDefaultNeedsSignIn) {
    return null
  }
  const login = options.systemDefault
  if (!login || !login.hasAuth || login.authKind !== 'oauth') {
    return null
  }
  const loginProviderId = normalizeIdentityId(login.providerAccountId)
  const loginEmail = normalizeCodexAccountEmail(login.email)
  if (!loginProviderId || !loginEmail) {
    return null
  }
  const loginWorkspaceId = normalizeIdentityId(login.workspaceAccountId)
  const matches = options.accounts.filter((account) => {
    if (account.managedHomeRuntime === 'wsl') {
      return false
    }
    const accountProviderId = normalizeIdentityId(account.providerAccountId)
    if (!accountProviderId || accountProviderId !== loginProviderId) {
      return false
    }
    if (normalizeCodexAccountEmail(account.email) !== loginEmail) {
      return false
    }
    return workspaceIdsCompatible(
      loginProviderId,
      loginWorkspaceId,
      accountProviderId,
      normalizeIdentityId(account.workspaceAccountId)
    )
  })
  if (matches.length === 0) {
    return null
  }
  if (options.activeAccountId) {
    const activeMatch = matches.find((account) => account.id === options.activeAccountId)
    if (activeMatch) {
      return activeMatch
    }
  }
  return matches[0]
}

/** Display-only resolution for hiding/merging a confirmed duplicate Codex CLI login row. */
export function resolveCodexCliLoginDuplicateDisplay<T extends CodexDuplicateCandidateAccount>(
  options: CodexCliLoginDuplicateOptions<T> & {
    showDuplicate: boolean
    /** Keep the row visible even when confirmed duplicate (e.g. remote Windows WSL reset lane). */
    keepVisible?: boolean
  }
): CodexCliLoginDuplicateDisplay<T> {
  const duplicateAccount = findDuplicateSavedCodexAccount(options)
  if (!duplicateAccount) {
    return {
      duplicateAccount: null,
      hideSystemDefaultRow: false,
      mergedIntoSavedAccountId: null
    }
  }
  const hideSystemDefaultRow = !options.showDuplicate && !options.keepVisible
  return {
    duplicateAccount,
    hideSystemDefaultRow,
    mergedIntoSavedAccountId: hideSystemDefaultRow ? duplicateAccount.id : null
  }
}
