import type { Store } from '../../persistence/loading-store/store'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '#shared/agent-accounts/host-system-default-usage'
import { getManagedAccountDisplayName } from '#shared/agent-accounts/managed-account-display-names'

/** Wires desktop-configured external usage sources and account metadata into RateLimitService. */
export function registerExternalUsageResolvers(store: Store, rateLimits: RateLimitService): void {
  rateLimits.setExternalUsageConfigResolver(() => store.getSettings().externalUsageSources)
  rateLimits.setExternalAccountMetadataResolver((provider, accountId) => {
    if (provider === 'claude') {
      if (!accountId || accountId === HOST_SYSTEM_DEFAULT_USAGE_IDS.claude) {
        return {}
      }
      const settings = store.getSettings()
      const account = settings.claudeManagedAccounts.find((entry) => entry.id === accountId)
      return {
        displayName: getManagedAccountDisplayName(
          settings.managedAccountDisplayNames,
          'claude',
          accountId
        ),
        email: account?.email ?? null,
        organizationName: account?.organizationName ?? null
      }
    }
    if (provider === 'codex') {
      if (!accountId || accountId === HOST_SYSTEM_DEFAULT_USAGE_IDS.codex) {
        return {}
      }
      const settings = store.getSettings()
      const account = settings.codexManagedAccounts.find((entry) => entry.id === accountId)
      return {
        displayName: getManagedAccountDisplayName(
          settings.managedAccountDisplayNames,
          'codex',
          accountId
        ),
        email: account?.email ?? null,
        organizationName: account?.workspaceLabel ?? null
      }
    }
    return {}
  })
}
