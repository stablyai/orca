import { isSameUsageSlot } from '../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  RateLimitState
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { Translate } from '@/i18n/use-translate'
import { createPendingProviderSnapshot } from '../composition/status-bar-provider-visibility'
import {
  describeUnverifiableOwner,
  isSetUpHere,
  mapProviders,
  ownerPlaceholderSnapshot,
  type OwnerUsageFailureReason
} from './owner-usage-rate-limits'

// Match the service's stale reading cutoff for previews retained between menu opens.
const MAX_CODEX_PREVIEW_AGE_MS = 30 * 60_000

/** One account-owned provider of a WSL distro owner, resolved on its own so a live slot never blanks. */
export type WslProviderState =
  | { kind: 'value'; reading: ProviderRateLimits | null }
  | { kind: 'pending' }
  | { kind: 'failed'; reason: OwnerUsageFailureReason }

type WslReadProvider = 'claude' | 'codex' | 'antigravity' | 'copilot'

/** A WSL distro's usage: Claude, Codex, Antigravity, Copilot, plus a saved GLM plan; other locally configured slots fail closed. */
export function wslOwnerRateLimits(
  local: RateLimitState,
  distro: string,
  providers: Record<'claude' | 'codex' | 'antigravity', WslProviderState> & {
    /** Absent when the distro's Copilot is not read, so its slot keeps the not-shown placeholder. */
    copilot?: WslProviderState
  },
  copy: { ownerLabel: string; notShown: string },
  t?: Translate,
  antigravityAccounts: AntigravityAccountUsage[] = []
): RateLimitState {
  const resolve = (key: WslReadProvider, state: WslProviderState): ProviderRateLimits | null => {
    if (state.kind === 'value') {
      return state.reading
    }
    if (state.kind === 'pending') {
      return createPendingProviderSnapshot(key)
    }
    if (
      key === 'antigravity' &&
      state.reason === 'unsupported-owner' &&
      !isSetUpHere(local, 'antigravity')
    ) {
      return null
    }
    return ownerPlaceholderSnapshot(
      key,
      describeUnverifiableOwner(copy.ownerLabel, state.reason, t),
      {
        unverifiableOwner: true
      }
    )
  }
  const target = { runtime: 'wsl', wslDistro: distro } as const
  const notShown = (key: Parameters<typeof isSetUpHere>[1]): ProviderRateLimits | null =>
    isSetUpHere(local, key)
      ? ownerPlaceholderSnapshot(key, copy.notShown, { unverifiableOwner: true })
      : null
  const now = Date.now()
  const copilotReading = providers.copilot
    ? resolve('copilot', providers.copilot)
    : notShown('copilot')
  // Why: carry the distro's own confirmed sign-in flag so signed-in unavailable rows stay visible without reusing desktop auth.
  const copilotAuthConfigured =
    providers.copilot?.kind === 'value' &&
    copilotReading !== null &&
    (copilotReading.status === 'ok' || Boolean(copilotReading.usageMetadata?.account?.id))
  return createEmptyRateLimitState({
    // Only fail closed for providers actually set up on this desktop; unconfigured ones stay absent.
    ...mapProviders(notShown),
    // Why: this desktop owns the distro's accounts, and a GLM plan key saved here is not tied to a runtime.
    ...(local.zcodePlanApiKeyConfigured
      ? { zcode: local.zcode, zcodePlanApiKeyConfigured: true }
      : {}),
    claude: resolve('claude', providers.claude),
    codex: resolve('codex', providers.codex),
    antigravity: resolve('antigravity', providers.antigravity),
    inactiveCodexAccounts: local.inactiveCodexAccounts.filter(({ accountId, rateLimits }) => {
      if (!accountId || rateLimits?.provider !== 'codex' || rateLimits.status !== 'ok') {
        return false
      }
      if (!(rateLimits.updatedAt > now - MAX_CODEX_PREVIEW_AGE_MS && rateLimits.updatedAt <= now)) {
        return false
      }
      if (
        [rateLimits.session, rateLimits.weekly, ...(rateLimits.buckets ?? [])].some(
          (window) => window?.resetsAt != null && window.resetsAt <= now
        )
      ) {
        return false
      }
      const slot = { ...target, accountId }
      const metadata = rateLimits.usageMetadata
      return (
        isSameUsageSlot(metadata?.readingAccount, slot) &&
        (!metadata?.attemptedAccount || isSameUsageSlot(metadata.attemptedAccount, slot))
      )
    }),
    copilot: copilotReading,
    copilotAuthConfigured,
    claudeTarget: target,
    codexTarget: target,
    antigravityTarget: target,
    antigravityAccounts,
    // Inactive Antigravity accounts are read only on the host target.
    inactiveAntigravityReads: antigravityAccounts
      .filter((account) => !account.active)
      .map((account) => ({ accountId: account.accountId, status: 'not-read' }))
  })
}
