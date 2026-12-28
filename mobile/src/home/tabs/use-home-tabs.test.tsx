import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_HOME_TAB_CONFIG, setHomeTabConfig, toggleHomeTabHidden } from './home-tab-order'
import type { HomeTabId } from './home-tabs'
import { useHomeTabs } from './use-home-tabs'

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined)
  }
}))

vi.mock('../../navigation/restore/launch-place-session', () => ({
  recordHomeTab: vi.fn(),
  takeLaunchHomeTab: vi.fn(async () => null)
}))

describe('useHomeTabs', () => {
  afterEach(() => {
    setHomeTabConfig(DEFAULT_HOME_TAB_CONFIG)
  })

  it('keeps an already-hidden tab open on explicit in-app navigation and falls back only when newly hidden', async () => {
    // Hydrate with agents already hidden.
    const withHiddenAgents = toggleHomeTabHidden(DEFAULT_HOME_TAB_CONFIG, 'agents').config
    setHomeTabConfig(withHiddenAgents)

    const latest: { current: ReturnType<typeof useHomeTabs> | null } = { current: null }
    function Harness() {
      latest.current = useHomeTabs()
      return null
    }

    const mounted: { renderer: ReactTestRenderer | null } = { renderer: null }
    await act(async () => {
      mounted.renderer = create(createElement(Harness))
      await Promise.resolve()
    })

    expect(latest.current?.tab).toBe('feed')

    // Explicit in-app navigation (e.g. "See all agents" in Feed) stays on hidden tab.
    await act(async () => {
      latest.current?.selectTab('agents')
    })
    expect(latest.current?.tab).toBe('agents')

    // Switching to a visible tab and then hiding it in More auto-falls back to fallbackTab.
    await act(async () => {
      latest.current?.selectTab('recent' as HomeTabId)
    })
    expect(latest.current?.tab).toBe('recent')

    await act(async () => {
      setHomeTabConfig(toggleHomeTabHidden(withHiddenAgents, 'recent').config)
    })
    expect(latest.current?.tab).toBe('feed')

    await act(async () => {
      mounted.renderer?.unmount()
    })
  })
})
