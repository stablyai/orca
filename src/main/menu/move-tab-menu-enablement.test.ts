import { describe, expect, it } from 'vitest'
import { canMoveFocusedTabToNewWindow } from './move-tab-menu-enablement'

const tabWindows: Record<string, readonly string[]> = {
  'tab-one': ['t1'],
  'tab-two': ['t1', 't2']
}
const lookup = (windowKey: string) =>
  tabWindows[windowKey] ? { tabIds: tabWindows[windowKey] } : undefined

describe('canMoveFocusedTabToNewWindow', () => {
  it('is off only for the only tab of a tab window', () => {
    expect(canMoveFocusedTabToNewWindow(lookup, 'tab-one')).toBe(false)
    expect(canMoveFocusedTabToNewWindow(lookup, 'tab-two')).toBe(true)
    expect(canMoveFocusedTabToNewWindow(lookup, 'main')).toBe(true)
  })

  it('is off with no focused window or no ownership service', () => {
    expect(canMoveFocusedTabToNewWindow(lookup, null)).toBe(false)
    expect(canMoveFocusedTabToNewWindow(undefined, 'main')).toBe(false)
  })
})
