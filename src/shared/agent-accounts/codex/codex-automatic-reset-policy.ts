import type { ProviderRateLimits } from '../../agent-usage/rate-limits/rate-limit-types'
import type { CodexManagedAccountSummary } from '../managed-account-types'

export const CODEX_EXPIRING_RESET_WINDOW_MS = 30 * 60_000
export const CODEX_LOW_QUOTA_RESET_USED_PERCENT = 99
export type CodexAutomaticResetKind = 'expiry' | 'low-quota'
export type CodexAutomaticResetPolicy =
  | { kind: 'expiry'; expiresAt: number }
  | { kind: 'low-quota'; expiresAt: number | null }

type ResetAccount = Pick<
  CodexManagedAccountSummary,
  'autoUseExpiringReset' | 'autoUseResetOnLowQuota'
>

export function codexAutomaticResetEnabled(account: ResetAccount): boolean {
  return account.autoUseExpiringReset === true || account.autoUseResetOnLowQuota === true
}

export function codexUsageNeedsReset(limits: ProviderRateLimits): boolean {
  return [limits.session, limits.weekly].some(
    (window) =>
      window !== null &&
      Number.isFinite(window.usedPercent) &&
      window.usedPercent >= CODEX_LOW_QUOTA_RESET_USED_PERCENT
  )
}

export function codexAutomaticResetPolicy(
  account: ResetAccount,
  limits: ProviderRateLimits | null | undefined,
  now: number,
  kind?: CodexAutomaticResetKind
): CodexAutomaticResetPolicy | null {
  if (limits?.status !== 'ok' || (limits.rateLimitResetCredits?.availableCount ?? 0) <= 0) {
    return null
  }
  const reported = limits.rateLimitResetCredits?.nextExpiresAt
  const expiresAt = typeof reported === 'number' && Number.isSafeInteger(reported) ? reported : null
  if (expiresAt !== null && expiresAt <= now) {
    return null
  }
  if (
    kind !== 'low-quota' &&
    account.autoUseExpiringReset === true &&
    expiresAt !== null &&
    expiresAt - now <= CODEX_EXPIRING_RESET_WINDOW_MS
  ) {
    return { kind: 'expiry', expiresAt }
  }
  return kind !== 'expiry' &&
    account.autoUseResetOnLowQuota === true &&
    codexUsageNeedsReset(limits)
    ? { kind: 'low-quota', expiresAt }
    : null
}

export function codexAutomaticResetStillAllowed(
  account: ResetAccount,
  policy: CodexAutomaticResetPolicy,
  now: number
): boolean {
  return (
    (policy.expiresAt === null || policy.expiresAt > now) &&
    (policy.kind === 'expiry'
      ? account.autoUseExpiringReset === true
      : account.autoUseResetOnLowQuota === true)
  )
}
