import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_HOME_TAB_CONFIG,
  HOME_TAB_ORDER_KEY,
  computeMoreTabBadge,
  decodeHomeTabConfig,
  firstVisibleInlineTab,
  isDefaultHomeTabConfig,
  isHomeTabConfigHydrated,
  readHomeTabConfig,
  reorderHomeTabs,
  resolveHomeTabBadges,
  seedHomeTabOrder,
  splitTabBarAndMore,
  toggleHomeTabHidden,
  whenHomeTabConfigHydrated,
  type HomeTabConfig
} from './home-tab-order'

vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }))

describe('home-tab-order', () => {
  it('defaults to Feed, Recent, Folders, Usage in bar with Workspaces first under More', () => {
    const { barItems, moreItems, hiddenItems } = splitTabBarAndMore(DEFAULT_HOME_TAB_CONFIG, {
      showArtifacts: false
    })
    expect(barItems).toEqual(['feed', 'recent', 'folders', 'usage'])
    expect(moreItems).toEqual(['workspaces', 'bots', 'agents', 'activity', 'automations', 'tasks'])
    expect(hiddenItems).toEqual([])
    expect(isDefaultHomeTabConfig(DEFAULT_HOME_TAB_CONFIG)).toBe(true)
    expect(HOME_TAB_ORDER_KEY).toBe('orca:homeTabOrder:v1')
  })

  it('migrates legacy string[] order keeping custom slots and placing Workspaces first under More', () => {
    const decoded = decodeHomeTabConfig(JSON.stringify(['bots', 'agents', 'usage', 'activity']))
    expect(decoded.barSlots).toBe(4)
    expect(decoded.hidden).toEqual([])
    expect(decoded.order.slice(0, 5)).toEqual(['feed', 'bots', 'agents', 'usage', 'workspaces'])
  })

  it('migrates saved object config predating Workspaces without displacing pinned bar tabs', () => {
    const older: Omit<HomeTabConfig, 'order'> & { order: string[] } = {
      order: [
        'feed',
        'folders',
        'recent',
        'usage',
        'bots',
        'agents',
        'activity',
        'automations',
        'tasks',
        'artifacts'
      ],
      hidden: ['activity'],
      barSlots: 4
    }
    const decoded = decodeHomeTabConfig(JSON.stringify(older))
    expect(decoded.order.slice(0, 5)).toEqual(['feed', 'folders', 'recent', 'usage', 'workspaces'])
    expect(decoded.hidden).toEqual(['activity'])
  })

  it('decodes malformed payloads safely to defaults', () => {
    expect(decodeHomeTabConfig(null)).toEqual(DEFAULT_HOME_TAB_CONFIG)
    expect(decodeHomeTabConfig('{bad json')).toEqual(DEFAULT_HOME_TAB_CONFIG)
    expect(decodeHomeTabConfig('42')).toEqual(DEFAULT_HOME_TAB_CONFIG)
  })

  it('keeps an explicit workspaces order when already present', () => {
    const own = [
      'feed',
      'workspaces',
      'recent',
      'folders',
      'usage',
      'bots',
      'agents',
      'activity',
      'automations',
      'tasks',
      'artifacts'
    ] as const
    const decoded = decodeHomeTabConfig(JSON.stringify({ order: own, hidden: [], barSlots: 4 }))
    expect(decoded.order).toEqual(own)
  })

  it('prevents hiding the last visible inline tab', () => {
    let config: HomeTabConfig = DEFAULT_HOME_TAB_CONFIG
    const inlineTabs = [
      'recent',
      'folders',
      'usage',
      'workspaces',
      'bots',
      'agents',
      'activity',
      'automations'
    ] as const
    for (const id of inlineTabs) {
      const res = toggleHomeTabHidden(config, id)
      expect(res.blocked).toBeNull()
      config = res.config
    }
    const blocked = toggleHomeTabHidden(config, 'feed')
    expect(blocked.blocked).toBe('last_visible_inline_tab')
    expect(firstVisibleInlineTab(blocked.config)).toBe('feed')
  })

  it('avoids double-counting asks inside More while Feed is visible', () => {
    const badges = resolveHomeTabBadges({
      config: DEFAULT_HOME_TAB_CONFIG,
      feedBadge: 5,
      botsBadge: 3,
      agentsBadge: 2,
      activityBadge: 4
    })
    expect(badges.feed).toBe(5)
    expect(badges.recent).toBe(0)
    expect(badges.folders).toBe(0)
    expect(badges.workspaces).toBe(0)
    expect(badges.bots).toBe(0)
    expect(badges.agents).toBe(0)
    expect(badges.activity).toBe(0)

    const { barItems, moreItems } = splitTabBarAndMore(DEFAULT_HOME_TAB_CONFIG, {
      showArtifacts: false
    })
    expect(
      computeMoreTabBadge(barItems, moreItems, {
        feed: 5,
        bots: 3,
        agents: 2,
        activity: 4
      })
    ).toBe(0)
  })

  it('reorders listed items without disturbing unlisted unavailable items', () => {
    const next = reorderHomeTabs(DEFAULT_HOME_TAB_CONFIG, ['folders', 'recent', 'feed'])
    expect(next.order.slice(0, 3)).toEqual(['folders', 'recent', 'feed'])
    expect(next.order.at(-1)).toBe('artifacts')
  })

  it('hydrates from seedHomeTabOrder', async () => {
    seedHomeTabOrder(
      Promise.resolve(
        JSON.stringify({
          order: ['folders', 'recent', 'usage', 'feed', 'workspaces'],
          hidden: ['feed'],
          barSlots: 4
        })
      )
    )
    await whenHomeTabConfigHydrated(200)
    expect(isHomeTabConfigHydrated()).toBe(true)
    expect(readHomeTabConfig().order.slice(0, 4)).toEqual(['folders', 'recent', 'usage', 'feed'])
    expect(readHomeTabConfig().hidden).toEqual(['feed'])
  })
})
