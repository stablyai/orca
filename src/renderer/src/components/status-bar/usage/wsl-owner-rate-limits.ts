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
  isSignInSavedHereOnly,
  mapProviders,
  ownerPlaceholderSnapshot,
  type OwnerUsageFailureReason
} from './owner-usage-rate-limits'

/** One account-owned provider of a WSL distro owner, resolved on its own so a live slot never blanks. */
export type WslProviderState =
  | { kind: 'value'; reading: ProviderRateLimits | null }
  | { kind: 'pending' }
  | { kind: 'failed'; reason: OwnerUsageFailureReason }

export type WslReadProvider = 'claude' | 'codex' | 'antigravity' | 'copilot' | 'grok'

/** A WSL distro's usage: Claude, Codex, Antigravity, Copilot, Grok, plus plans read with a key saved here; other locally configured slots fail closed. */
export function wslOwnerRateLimits(
  local: RateLimitState,
  distro: string,
  providers: Record<'claude' | 'codex' | 'antigravity', WslProviderState> & {
    /** Absent when the distro's Copilot is not read, so its slot keeps the not-shown placeholder. */
    copilot?: WslProviderState
    /** Absent when the distro's Grok is not read. */
    grok?: WslProviderState
  },
  copy: { ownerLabel: string; notShown: string },
  t?: Translate,
  antigravityAccounts: AntigravityAccountUsage[] = []
): RateLimitState {
  const resolve = (key: WslReadProvider, state: WslProviderState): ProviderRateLimits | null => {
    if (state.kind === 'value') {
      // Why: a Copilot read that failed before finding a sign-in is no sign of an account.
      const isUnprovenCopilot =
        key === 'copilot' &&
        state.reading?.status === 'error' &&
        !state.reading.usageMetadata?.account?.id &&
        !isSetUpHere(local, key)
      return isUnprovenCopilot ? null : state.reading
    }
    if (state.kind === 'pending') {
      return createPendingProviderSnapshot(key)
    }
    if (
      // Why: these are read without a desktop sign-in, so a failed read is no sign of an account.
      (key === 'copilot' ||
        key === 'grok' ||
        (key === 'antigravity' && state.reason === 'unsupported-owner')) &&
      !isSetUpHere(local, key)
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
  const copilotReading = providers.copilot
    ? resolve('copilot', providers.copilot)
    : notShown('copilot')
  // Why: carry the distro's own confirmed sign-in flag so signed-in unavailable rows stay visible without reusing desktop auth.
  const copilotAuthConfigured =
    providers.copilot?.kind === 'value' &&
    copilotReading !== null &&
    (copilotReading.status === 'ok' || Boolean(copilotReading.usageMetadata?.account?.id))
  const grokReading = providers.grok ? resolve('grok', providers.grok) : notShown('grok')
  const grokFailureKind = grokReading?.usageMetadata?.failureKind
  const grokAuthConfigured =
    providers.grok?.kind === 'value' &&
    grokReading !== null &&
    grokReading.usageMetadata?.unsupportedUsage !== true &&
    grokFailureKind !== 'missing-credentials' &&
    grokFailureKind !== 'cli-unavailable'
  return createEmptyRateLimitState({
    // Why: a key saved on this desktop is not tied to a runtime, so its reading holds for the distro too.
    // Others fail closed only when set up on this desktop; unconfigured ones stay absent.
    ...mapProviders((key) => (isSignInSavedHereOnly(local, key) ? local[key] : notShown(key))),
    minimaxCookieConfigured: local.minimaxCookieConfigured,
    minimaxApiKeyConfigured: local.minimaxApiKeyConfigured,
    zcodePlanApiKeyConfigured: local.zcodePlanApiKeyConfigured,
    deepseekApiKeyConfigured: local.deepseekApiKeyConfigured,
    ...(local.zcodePlanApiKeyConfigured ? { zcodePlans: local.zcodePlans } : {}),
    claude: resolve('claude', providers.claude),
    codex: resolve('codex', providers.codex),
    antigravity: resolve('antigravity', providers.antigravity),
    // Rows match these by account id, and a saved account belongs to one distro.
    inactiveClaudeAccounts: local.inactiveClaudeAccounts,
    inactiveCodexAccounts: local.inactiveCodexAccounts,
    copilot: copilotReading,
    copilotAuthConfigured,
    grok: grokReading,
    grokAuthConfigured,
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
