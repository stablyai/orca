import { DSH_LOCAL_GATEWAY_SECTION_ID } from '@/components/settings/agents/agent-settings-navigation'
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

export function usageProviderSettingsTarget(
  provider: ProviderRateLimits['provider'] | null,
  remoteOwned: boolean,
  usesDshGateway: boolean
) {
  if (provider === 'deepseek' && usesDshGateway) {
    return { pane: 'agents', sectionId: DSH_LOCAL_GATEWAY_SECTION_ID } as const
  }
  const sectionId = provider ? getUsageProviderAccountsSectionId(provider) : null
  // A placeholder for a CLI-owned provider still leads to the host's accounts.
  if (provider && !sectionId && !remoteOwned) {
    return null
  }
  return { pane: 'accounts', ...(sectionId ? { sectionId } : {}) } as const
}

/** Whether a signed-out usage row is a Sign in shortcut to Settings instead of the provider's menu. */
export function usageRowSignInOpensSettings(
  provider: ProviderRateLimits['provider'],
  settings: Pick<GlobalSettings, 'activeRuntimeEnvironmentId' | 'claudeManagedAccounts'> | null
): boolean {
  if (getUsageProviderAccountsSectionId(provider) === null) {
    return false
  }
  // Saved local Claude accounts offer inline sign-in; remote rosters are absent from local settings and keep the shortcut.
  return !(
    provider === 'claude' &&
    !settings?.activeRuntimeEnvironmentId?.trim() &&
    (settings?.claudeManagedAccounts?.length ?? 0) > 0
  )
}
