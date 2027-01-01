import type { AutomationHostCatalogEntry } from '@/components/automations/hosts/automation-host-catalog-types'

export function automationSidebarFailedHosts<
  T extends Pick<AutomationHostCatalogEntry, 'stableKey' | 'authorityHealth'>
>(entries: readonly T[]): T[] {
  return entries.filter(
    (entry) =>
      entry.authorityHealth === 'stale-error' ||
      entry.authorityHealth === 'unavailable' ||
      entry.authorityHealth === 'incompatible'
  )
}

export function automationSidebarHasLoadingHosts(
  entries: readonly Pick<AutomationHostCatalogEntry, 'authorityHealth'>[]
): boolean {
  return entries.some(
    (entry) => entry.authorityHealth === 'loading' || entry.authorityHealth === 'refreshing'
  )
}
