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

/** One account-owned provider of a WSL distro owner, resolved on its own so a live slot never blanks. */
export type WslProviderState =
  | { kind: 'value'; reading: ProviderRateLimits | null }
  | { kind: 'pending' }
  | { kind: 'failed'; reason: OwnerUsageFailureReason }

/** A WSL distro's usage: Claude, Codex, Antigravity, plus a saved GLM plan; other locally configured slots fail closed. */
export function wslOwnerRateLimits(
  local: RateLimitState,
  distro: string,
  providers: Record<'claude' | 'codex' | 'antigravity', WslProviderState>,
  copy: { ownerLabel: string; notShown: string },
  t?: Translate,
  antigravityAccounts: AntigravityAccountUsage[] = []
): RateLimitState {
  const resolve = (key: 'claude' | 'codex' | 'antigravity'): ProviderRateLimits | null => {
    const state = providers[key]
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
  return createEmptyRateLimitState({
    // Only fail closed for providers actually set up on this desktop; unconfigured ones stay absent.
    ...mapProviders((key) =>
      isSetUpHere(local, key)
        ? ownerPlaceholderSnapshot(key, copy.notShown, { unverifiableOwner: true })
        : null
    ),
    // Why: this desktop owns the distro's accounts, and a GLM plan key saved here is not tied to a runtime.
    ...(local.zcodePlanApiKeyConfigured
      ? { zcode: local.zcode, zcodePlanApiKeyConfigured: true }
      : {}),
    claude: resolve('claude'),
    codex: resolve('codex'),
    antigravity: resolve('antigravity'),
    claudeTarget: target,
    codexTarget: target,
    antigravityTarget: target,
    antigravityAccounts
  })
}
