import { describe, expect, it, vi } from 'vitest'
import { WindowPageRows } from './window-page-rows'

describe('window page rows: tab mutes', () => {
  it('a mute holds until unmuted, a closed tab, or a reloaded window', () => {
    const rows = new WindowPageRows()
    const changed = vi.fn()
    rows.setListener(changed)
    rows.setTabMuted('tab-a', true, 'wt')
    rows.setTabMuted('tab-b', true, 'wt')
    expect(changed).toHaveBeenCalledTimes(2)
    // A repeat changes nothing, so the rows are not refreshed again.
    rows.setTabMuted('tab-a', true, 'wt')
    expect(changed).toHaveBeenCalledTimes(2)
    rows.forgetTab('tab-a')
    expect(rows.isTabMuted('tab-a')).toBe(false)
    expect(rows.isTabMuted('tab-b')).toBe(true)
    rows.clearTabMutes()
    expect(rows.isTabMuted('tab-b')).toBe(false)
  })
})
