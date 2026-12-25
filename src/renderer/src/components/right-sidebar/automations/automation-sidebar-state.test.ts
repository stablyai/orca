import { describe, expect, it } from 'vitest'
import type { AutomationHostCatalogEntry } from '@/components/automations/hosts/automation-host-catalog-types'
import {
  automationSidebarFailedHosts,
  automationSidebarHasLoadingHosts,
  shouldProcessPendingAutomationNavigation
} from './automation-sidebar-state'

describe('automation sidebar state', () => {
  it('leaves pending navigation for the full page to process after the sidebar mounts', () => {
    expect(shouldProcessPendingAutomationNavigation(false, { automationId: 'a' })).toBe(false)
    expect(shouldProcessPendingAutomationNavigation(true, { automationId: 'a' })).toBe(true)
  })

  it('surfaces a failed host even when another host returned rows', () => {
    const entries: Pick<AutomationHostCatalogEntry, 'stableKey' | 'authorityHealth'>[] = [
      { stableKey: 'good', authorityHealth: 'fresh' },
      { stableKey: 'failed', authorityHealth: 'stale-error' },
      { stableKey: 'unavailable', authorityHealth: 'unavailable' }
    ]

    expect(automationSidebarFailedHosts(entries).map((entry) => entry.stableKey)).toEqual([
      'failed',
      'unavailable'
    ])
  })

  it('keeps the empty state pending while any host catalog query is loading', () => {
    expect(automationSidebarHasLoadingHosts([{ authorityHealth: 'loading' }])).toBe(true)
    expect(automationSidebarHasLoadingHosts([{ authorityHealth: 'refreshing' }])).toBe(true)
    expect(automationSidebarHasLoadingHosts([{ authorityHealth: 'fresh' }])).toBe(false)
  })
})
