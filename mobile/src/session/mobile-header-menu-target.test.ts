import { describe, expect, it } from 'vitest'
import type { MobileSessionTab } from './tabs/mobile-session-tabs'
import {
  mobileSessionHeaderMenuScopeKey,
  resolveMobileSessionHeaderMenu
} from './mobile-header-menu-target'

const tabA: MobileSessionTab = {
  type: 'terminal',
  id: 'tab-a',
  title: 'Tab A',
  terminal: 'term-a',
  isActive: true
}

const tabB: MobileSessionTab = {
  type: 'terminal',
  id: 'tab-b',
  title: 'Tab B',
  terminal: 'term-b',
  isActive: false
}

const scopeKey = mobileSessionHeaderMenuScopeKey('host-1', 'wt-1')

describe('resolveMobileSessionHeaderMenu', () => {
  it('stays open on its pinned tab while active and invalidates without retargeting on tab switch, removal, or workspace change', () => {
    const pinned = { scopeKey, tabId: 'tab-a' }

    expect(
      resolveMobileSessionHeaderMenu({
        target: pinned,
        scopeKey,
        activeSessionTabId: 'tab-a',
        sessionTabs: [tabA, tabB]
      })
    ).toEqual({ visible: true, tab: tabA, stale: false })

    // Host navigation switches active tab to tab-b: menu must dismiss as stale, never return tabB.
    expect(
      resolveMobileSessionHeaderMenu({
        target: pinned,
        scopeKey,
        activeSessionTabId: 'tab-b',
        sessionTabs: [tabA, tabB]
      })
    ).toEqual({ visible: false, tab: null, stale: true })

    // Pinned tab disappears even before activeSessionTabId clears: still dismisses as stale.
    expect(
      resolveMobileSessionHeaderMenu({
        target: pinned,
        scopeKey,
        activeSessionTabId: 'tab-a',
        sessionTabs: [tabB]
      })
    ).toEqual({ visible: false, tab: null, stale: true })

    // Workspace/host route reuse invalidates both tab-bound and workspace-only menus.
    expect(
      resolveMobileSessionHeaderMenu({
        target: { scopeKey, tabId: null },
        scopeKey: mobileSessionHeaderMenuScopeKey('host-1', 'wt-2'),
        activeSessionTabId: null,
        sessionTabs: []
      })
    ).toEqual({ visible: false, tab: null, stale: true })
  })

  it('invalidates a pinned target when only the execution host changes', () => {
    expect(
      resolveMobileSessionHeaderMenu({
        target: { scopeKey, tabId: 'tab-a' },
        scopeKey: mobileSessionHeaderMenuScopeKey('host-1', 'wt-1', 'ssh:server'),
        activeSessionTabId: 'tab-a',
        sessionTabs: [tabA]
      })
    ).toEqual({ visible: false, tab: null, stale: true })
  })

  it('keeps a workspace-only menu open without binding to a tab that activates later', () => {
    expect(
      resolveMobileSessionHeaderMenu({
        target: { scopeKey, tabId: null },
        scopeKey,
        activeSessionTabId: 'tab-b',
        sessionTabs: [tabB]
      })
    ).toEqual({ visible: true, tab: null, stale: false })
  })
})
