import {
  getManagedAccountDisplayName,
  type ManagedAccountDisplayNames
} from '../../../shared/agent-accounts/managed-account-display-names'
import type {
  CodexManagedAccount,
  CodexRateLimitAccountsState,
  CodexManagedAccountSummary
} from '../../../shared/agent-accounts/managed-account-types'
import type { CodexResetCreditExpectedScope } from '../../../shared/agent-accounts/codex/codex-reset-credit-scope'
import type {
  CodexRateLimitResetOutcome,
  RateLimitState
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'

export type CodexAccountAddTarget = {
  copyLink?: boolean
  /** The caller gets a missing program itself and signs in again, so a miss is not the end. */
  getsMissingProgram?: boolean
  runtime?: 'host' | 'wsl'
  wslDistro?: string | null
}

export type CodexAccountReauthenticateOptions = {
  /** Local-only: activate after sign-in if this runtime had no selection before login. */
  activateIfSelectionWasEmpty?: boolean
}

export type CodexAccountServiceLifecycle = {
  onHostSystemDefaultSelected?: () => void
  onAccountReauthenticated?: (account: {
    accountId: string
    codexHome: string
  }) => Promise<void> | void
}

export type ManagedCodexHomeLocation = {
  managedHomePath: string
  managedHomeRuntime: 'host' | 'wsl'
  wslDistro: string | null
  wslLinuxHomePath: string | null
}

export type CodexResetCreditRejectedBeforeProviderReason =
  | 'targetChanged'
  | 'accountChanged'
  | 'accountRevisionChanged'
  | 'accountRuntimeChanged'
  | 'offerUnavailable'
  | 'offerChanged'

export type CodexResetCreditConsumedResult = {
  outcome: CodexRateLimitResetOutcome
  scope: CodexResetCreditExpectedScope
  codex: CodexRateLimitAccountsState
  rateLimits: RateLimitState
}

export type CodexResetCreditRejectedBeforeProviderResult = {
  status: 'rejectedBeforeProvider'
  retryDisposition: 'discardAttempt'
  reason: CodexResetCreditRejectedBeforeProviderReason
  scope: CodexResetCreditExpectedScope
  codex: CodexRateLimitAccountsState
  rateLimits: RateLimitState
}

export type CodexResetCreditConsumeResult =
  | CodexResetCreditConsumedResult
  | CodexResetCreditRejectedBeforeProviderResult

export function toCodexManagedAccountSummary(
  account: CodexManagedAccount,
  names?: ManagedAccountDisplayNames
): CodexManagedAccountSummary {
  const displayName = getManagedAccountDisplayName(names, 'codex', account.id)
  return {
    id: account.id,
    email: account.email,
    ...(displayName
      ? ({ displayName } satisfies AddedReplyField<CodexManagedAccountSummary, 'displayName'>)
      : {}),
    managedHomeRuntime: account.managedHomeRuntime ?? 'host',
    wslDistro: account.wslDistro ?? null,
    providerAccountId: account.providerAccountId ?? null,
    workspaceLabel: account.workspaceLabel ?? null,
    workspaceAccountId: account.workspaceAccountId ?? null,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
    lastAuthenticatedAt: account.lastAuthenticatedAt
  }
}
