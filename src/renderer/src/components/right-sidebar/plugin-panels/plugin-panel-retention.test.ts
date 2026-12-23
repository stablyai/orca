import { describe, expect, it } from 'vitest'
import {
  evictHiddenPluginPanel,
  nextPluginPanelRetentionExpiry,
  NO_RETAINED_PLUGIN_PANELS,
  NO_SPLIT_RETAINED_PLUGIN_PANELS,
  PLUGIN_PANEL_RETAIN_HIDDEN_TTL_MS,
  PLUGIN_PANEL_RETAIN_LIMIT,
  reconcilePluginPanelRetention,
  reconcileSplitPluginPanelRetention,
  type PluginPanelRetention,
  type SplitPluginPanelRetention
} from './plugin-panel-retention'

const OPTED = new Set(['plugin:a/p', 'plugin:b/p', 'plugin:c/p'])
const retainable = (tabKey: string): boolean => OPTED.has(tabKey)

/** Shows each tab (or null) in turn, one second apart. */
function showInTurn(
  shown: (string | null)[],
  options: { limit?: number; ttlMs?: number; start?: PluginPanelRetention } = {}
): PluginPanelRetention {
  return shown.reduce<PluginPanelRetention>(
    (state, tabKey, index) =>
      reconcilePluginPanelRetention(state, {
        shown: tabKey,
        retainable,
        now: (index + 1) * 1000,
        limit: options.limit,
        ttlMs: options.ttlMs
      }),
    options.start ?? NO_RETAINED_PLUGIN_PANELS
  )
}

const keys = (state: PluginPanelRetention): string[] => state.map((entry) => entry.tabKey)

describe('reconcilePluginPanelRetention', () => {
  it('ships with one hidden panel per window and a 30 minute hidden limit', () => {
    expect(PLUGIN_PANEL_RETAIN_LIMIT).toBe(1)
    expect(PLUGIN_PANEL_RETAIN_HIDDEN_TTL_MS).toBe(30 * 60_000)
  })

  it('keeps the shown panel and stamps the one it hid', () => {
    const state = showInTurn(['plugin:a/p', 'plugin:b/p'])
    expect(state).toEqual([
      { tabKey: 'plugin:a/p', hiddenAt: 2000 },
      { tabKey: 'plugin:b/p', hiddenAt: null }
    ])
  })

  it('evicts the panel hidden longest ago once the cap is exceeded', () => {
    const state = showInTurn(['plugin:a/p', 'plugin:b/p', 'plugin:c/p'], { limit: 1 })
    expect(state).toEqual([
      { tabKey: 'plugin:b/p', hiddenAt: 3000 },
      { tabKey: 'plugin:c/p', hiddenAt: null }
    ])
    const two = showInTurn(['plugin:a/p', 'plugin:b/p', 'plugin:c/p', 'plugin:a/p'], { limit: 2 })
    // a was shown again, so b (hidden at 3000) is older than c (hidden at 4000).
    expect(two).toEqual([
      { tabKey: 'plugin:a/p', hiddenAt: null },
      { tabKey: 'plugin:b/p', hiddenAt: 3000 },
      { tabKey: 'plugin:c/p', hiddenAt: 4000 }
    ])
  })

  it('keeps mount order when a hidden panel is shown again, so no mounted slot moves', () => {
    const state = showInTurn(['plugin:a/p', 'plugin:b/p', 'plugin:a/p', null])
    expect(keys(state)).toEqual(['plugin:a/p'])
    const back = showInTurn(['plugin:a/p', 'plugin:b/p', 'plugin:a/p'])
    expect(keys(back)).toEqual(['plugin:a/p', 'plugin:b/p'])
  })

  it('never keeps a panel that did not opt in', () => {
    expect(keys(showInTurn(['plugin:x/p', 'plugin:a/p']))).toEqual(['plugin:a/p'])
    expect(showInTurn(['plugin:x/p', null])).toEqual([])
  })

  it('drops a hidden panel once it is no longer retainable (plugin removed or disabled)', () => {
    const state = showInTurn(['plugin:a/p', null])
    expect(keys(state)).toEqual(['plugin:a/p'])
    const next = reconcilePluginPanelRetention(state, {
      shown: null,
      retainable: () => false,
      now: 3000
    })
    expect(next).toEqual([])
  })

  it('drops a panel hidden for the whole time-to-live, and keeps one hidden for less', () => {
    const hidden = showInTurn(['plugin:a/p', null], { ttlMs: 10_000 })
    const at = (now: number): PluginPanelRetention =>
      reconcilePluginPanelRetention(hidden, { shown: null, retainable, now, ttlMs: 10_000 })
    expect(at(2000 + 9_999)).toBe(hidden)
    expect(at(2000 + 10_000)).toEqual([])
    expect(nextPluginPanelRetentionExpiry(hidden, 10_000)).toBe(12_000)
  })

  it('retains nothing at limit 0, which is the close-on-hide behaviour', () => {
    expect(showInTurn(['plugin:a/p', 'plugin:b/p'], { limit: 0 })).toEqual([
      { tabKey: 'plugin:b/p', hiddenAt: null }
    ])
    expect(showInTurn(['plugin:a/p', null], { limit: 0 })).toEqual([])
  })

  it('returns the same state when nothing changed', () => {
    const state = showInTurn(['plugin:a/p', 'plugin:b/p'])
    expect(
      reconcilePluginPanelRetention(state, { shown: 'plugin:b/p', retainable, now: 5000 })
    ).toBe(state)
  })
})

describe('evictHiddenPluginPanel', () => {
  it('closes a hidden panel and leaves the shown one alone', () => {
    const state = showInTurn(['plugin:a/p', 'plugin:b/p'])
    expect(keys(evictHiddenPluginPanel(state, 'plugin:a/p'))).toEqual(['plugin:b/p'])
    expect(evictHiddenPluginPanel(state, 'plugin:b/p')).toBe(state)
    expect(evictHiddenPluginPanel(state, 'plugin:z/p')).toBe(state)
  })
})

describe('nextPluginPanelRetentionExpiry', () => {
  it('is null with nothing hidden', () => {
    expect(nextPluginPanelRetentionExpiry(showInTurn(['plugin:a/p']))).toBeNull()
  })
})

describe('reconcileSplitPluginPanelRetention', () => {
  it('enforces one hidden panel across both split slots when the sidebar closes', () => {
    let state: SplitPluginPanelRetention = NO_SPLIT_RETAINED_PLUGIN_PANELS
    state = reconcileSplitPluginPanelRetention(state, {
      primaryShown: 'plugin:a/p',
      secondaryShown: 'plugin:b/p',
      retainable,
      now: 1000
    })
    expect(state).toEqual([
      { tabKey: 'plugin:a/p', hiddenAt: null, slot: 'primary' },
      { tabKey: 'plugin:b/p', hiddenAt: null, slot: 'secondary' }
    ])

    // Closing the sidebar hides both at once; shared limit of 1 retains primary and evicts secondary.
    state = reconcileSplitPluginPanelRetention(state, {
      primaryShown: null,
      secondaryShown: null,
      retainable,
      now: 2000
    })
    expect(state).toEqual([{ tabKey: 'plugin:a/p', hiddenAt: 2000, slot: 'primary' }])
  })

  it('evicts the oldest hidden panel across hosts and keeps a lone lower panel across close', () => {
    let state: SplitPluginPanelRetention = NO_SPLIT_RETAINED_PLUGIN_PANELS
    state = reconcileSplitPluginPanelRetention(state, {
      primaryShown: null,
      secondaryShown: 'plugin:b/p',
      retainable,
      now: 1000
    })
    state = reconcileSplitPluginPanelRetention(state, {
      primaryShown: null,
      secondaryShown: null,
      retainable,
      now: 2000
    })
    expect(state).toEqual([{ tabKey: 'plugin:b/p', hiddenAt: 2000, slot: 'secondary' }])

    // Opening a new panel in primary and then hiding it evicts the older hidden secondary panel.
    state = reconcileSplitPluginPanelRetention(state, {
      primaryShown: 'plugin:a/p',
      secondaryShown: null,
      retainable,
      now: 3000
    })
    state = reconcileSplitPluginPanelRetention(state, {
      primaryShown: 'plugin:c/p',
      secondaryShown: null,
      retainable,
      now: 4000
    })
    expect(state).toEqual([
      { tabKey: 'plugin:a/p', hiddenAt: 4000, slot: 'primary' },
      { tabKey: 'plugin:c/p', hiddenAt: null, slot: 'primary' }
    ])
  })

  it('deduplicates a retained panel moved to the sibling split slot', () => {
    let state: SplitPluginPanelRetention = NO_SPLIT_RETAINED_PLUGIN_PANELS
    state = reconcileSplitPluginPanelRetention(state, {
      primaryShown: 'plugin:a/p',
      secondaryShown: null,
      retainable,
      now: 1000
    })
    state = reconcileSplitPluginPanelRetention(state, {
      primaryShown: null,
      secondaryShown: 'plugin:a/p',
      retainable,
      now: 2000
    })
    expect(state).toEqual([{ tabKey: 'plugin:a/p', hiddenAt: null, slot: 'secondary' }])
  })
})
