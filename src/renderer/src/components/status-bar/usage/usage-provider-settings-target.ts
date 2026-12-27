import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getCodexStatusWslKey } from '../accounts/status-bar-runtime-targets'
import type { OwnerUsageRateLimits } from './use-owner-usage-rate-limits'

type UsageOwner = Pick<OwnerUsageRateLimits, 'accounts' | 'owner' | 'rateLimits' | 'remoteOwner'>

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

type SavedAccountSettings = Pick<
  GlobalSettings,
  'claudeManagedAccounts' | 'codexManagedAccounts'
> | null

/** Whether the computer whose usage is shown has saved accounts that the provider's menu can list. */
function ownerHasSavedAccounts(
  provider: ProviderRateLimits['provider'],
  { accounts, owner, rateLimits, remoteOwner }: UsageOwner,
  settings: SavedAccountSettings
): boolean {
  if (provider === 'antigravity') {
    return Boolean(rateLimits.antigravityAccounts?.length)
  }
  if (provider !== 'claude' && provider !== 'codex') {
    return false
  }
  // Why: this desktop keeps a WSL host's accounts beside its own; any other host lists its own.
  const distro = owner?.wslHostDistro ?? null
  if (remoteOwner && !distro) {
    return Boolean(accounts?.[provider].accounts.length)
  }
  const inDistro = (runtime: string | undefined, wslDistro: string | null | undefined): boolean =>
    !distro ||
    (runtime === 'wsl' && getCodexStatusWslKey(wslDistro) === getCodexStatusWslKey(distro))
  return provider === 'claude'
    ? Boolean(
        settings?.claudeManagedAccounts?.some((a) => inDistro(a.managedAuthRuntime, a.wslDistro))
      )
    : Boolean(
        settings?.codexManagedAccounts?.some((a) => inDistro(a.managedHomeRuntime, a.wslDistro))
      )
}

/** Whether a signed-out usage row is a Sign in shortcut to Settings instead of the provider's menu. */
export function usageRowSignInOpensSettings(
  provider: ProviderRateLimits['provider'],
  owner: UsageOwner,
  settings: SavedAccountSettings
): boolean {
  // Why: with saved accounts the menu lists them, so another one can be picked while this one is signed out.
  return (
    getUsageProviderAccountsSectionId(provider) !== null &&
    !ownerHasSavedAccounts(provider, owner, settings)
  )
}
