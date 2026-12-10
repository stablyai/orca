import { describe, expect, it, vi } from 'vitest'
import { WindowPageRows } from './window-page-rows'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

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

  it('a closed window leaves a windowless host serving its tabs unmuted, and says so', () => {
    const rows = new WindowPageRows()
    const seen: { worktreeId: string; muted: boolean }[] = []
    rows.setListener((worktreeId) => seen.push({ worktreeId, muted: rows.isTabMuted('tab-a') }))
    rows.setTabMuted('tab-a', true, 'wt-1')
    rows.setTabMuted('tab-b', true, 'wt-2')
    seen.length = 0
    // The window closed; the app stays up serving phones.
    rows.clearTabMutes()
    expect(seen).toEqual([
      { worktreeId: 'wt-1', muted: false },
      { worktreeId: 'wt-2', muted: false }
    ])
  })
})
