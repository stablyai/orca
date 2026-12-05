import { describe, expect, it } from 'vitest'
import { isMoveTabToNewWindowEnabled } from './move-tab-menu-enablement'

const tabWindows: Record<string, readonly string[]> = {
  'tab-one': ['t1'],
  'tab-two': ['t1', 't2']
}
const lookup = (windowKey: string) =>
  tabWindows[windowKey] ? { tabIds: tabWindows[windowKey] } : undefined

describe('isMoveTabToNewWindowEnabled', () => {
  it('is off only for the only tab of a tab window', () => {
    expect(isMoveTabToNewWindowEnabled(lookup, 'tab-one')).toBe(false)
    expect(isMoveTabToNewWindowEnabled(lookup, 'tab-two')).toBe(true)
    expect(isMoveTabToNewWindowEnabled(lookup, 'main')).toBe(true)
  })

  it('is off with no focused window or no ownership service', () => {
    expect(isMoveTabToNewWindowEnabled(lookup, null)).toBe(false)
    expect(isMoveTabToNewWindowEnabled(undefined, 'main')).toBe(false)
  })
})
