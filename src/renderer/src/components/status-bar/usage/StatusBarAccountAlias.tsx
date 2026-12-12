import type React from 'react'
import { useAppStore } from '@/store/index'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { getManagedAccountDisplayName } from '../../../../../shared/agent-accounts/managed-account-display-names'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'

export const STALE_USAGE_MAX_AGE_MS = 30 * 60_000

export function StatusBarAccountAlias({
  reading
}: {
  reading: ProviderRateLimits
}): React.JSX.Element | null {
  const { provider, usageMetadata, updatedAt } = reading
  const settings = useAppStore((state) => {
    if (provider !== 'claude' && provider !== 'codex') {
      return null
    }
    // A remote snapshot may reuse a local id. Only name the exact local reading.
    const target =
      provider === 'claude' ? state.rateLimits.claudeTarget : state.rateLimits.codexTarget
    return state.rateLimits[provider] === reading && target.runtime === 'host'
      ? state.settings
      : null
  })
  const slot = usageMetadata?.readingAccount
  const name =
    settings && slot?.accountId && (provider === 'claude' || provider === 'codex')
      ? getManagedAccountDisplayName(settings.managedAccountDisplayNames, provider, slot.accountId)
      : undefined
  const fresh = useNowSnapshot(
    60_000,
    (now) => now - updatedAt <= STALE_USAGE_MAX_AGE_MS,
    Boolean(name)
  )
  if (
    !name ||
    name.includes('@') ||
    !settings ||
    !fresh ||
    isWebClientLocation() ||
    !slot?.accountId ||
    slot.runtime !== 'host' ||
    slot.wslDistro ||
    reading.status !== 'ok' ||
    reading.error ||
    !usageMetadata ||
    usageMetadata.unverifiableOwner ||
    usageMetadata.ownerNotSetUp ||
    usageMetadata.authFailureAccount ||
    usageMetadata.failureKind ||
    usageMetadata.signedOutAt ||
    usageMetadata.apiKeyBilling
  ) {
    return null
  }
  const active =
    provider === 'claude'
      ? settings.activeClaudeManagedAccountIdsByRuntime
      : settings.activeCodexManagedAccountIdsByRuntime
  if (active?.host !== slot.accountId) {
    return null
  }
  const account =
    provider === 'claude'
      ? settings.claudeManagedAccounts.find(
          (a) => a.id === slot.accountId && a.managedAuthRuntime !== 'wsl'
        )
      : settings.codexManagedAccounts.find(
          (a) => a.id === slot.accountId && a.managedHomeRuntime !== 'wsl'
        )
  if (!account || account.signedOutAt || account.lastAuthenticatedAt > updatedAt) {
    return null
  }
  return <span className="max-w-16 truncate">{name}</span>
}
