import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'

export function getUsageProviderAccountsSectionId(
  provider: ProviderRateLimits['provider']
): string | null {
  switch (provider) {
    case 'claude':
      return 'accounts-claude'
    case 'codex':
      return 'accounts-codex'
    case 'gemini':
      return 'accounts-gemini'
    case 'opencode-go':
      return 'accounts-opencode-go'
    case 'minimax':
      return 'accounts-minimax'
    case 'grok':
      return 'accounts-grok'
    case 'antigravity':
      return 'accounts-antigravity'
    case 'cursor':
      return 'accounts-cursor'
    case 'copilot':
      return 'accounts-copilot'
    case 'kimi':
    case 'muse':
      // These CLIs keep their own credentials; Orca has no account settings for them.
      return null
    case 'zcode':
      return 'accounts-zcode'
    case 'deepseek':
      return 'accounts-deepseek'
    case 'mistral-vibe':
      return 'accounts-mistral-vibe'
  }
}

/** Whether a signed-out usage row is a Sign in shortcut to Settings instead of the provider's menu. */
export function usageRowSignInOpensSettings(
  provider: ProviderRateLimits['provider'],
  settings: Pick<
    GlobalSettings,
    'activeRuntimeEnvironmentId' | 'claudeManagedAccounts' | 'codexManagedAccounts'
  > | null,
  hasAntigravityAccounts: boolean
): boolean {
  if (getUsageProviderAccountsSectionId(provider) === null) {
    return false
  }
  // Why: with saved accounts the menu lists them, so another one can be picked while this one is signed out.
  if (provider === 'antigravity') {
    return !hasAntigravityAccounts
  }
  // Remote rosters are absent from local settings and keep the shortcut.
  if (settings?.activeRuntimeEnvironmentId?.trim()) {
    return true
  }
  const saved =
    provider === 'claude'
      ? settings?.claudeManagedAccounts
      : provider === 'codex'
        ? settings?.codexManagedAccounts
        : undefined
  return !saved?.length
}
