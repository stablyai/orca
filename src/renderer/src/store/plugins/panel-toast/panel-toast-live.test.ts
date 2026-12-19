import { describe, expect, it } from 'vitest'
import { isPanelToastInstanceCurrent, registerPanelToastInstance } from './panel-toast-live'

describe('panel toast live instances', () => {
  it('moves a tab to its successor and lets the old cleanup leave it alone', () => {
    const unregisterFirst = registerPanelToastInstance('plugin:a/p', 'instance-1')
    expect(isPanelToastInstanceCurrent('plugin:a/p', 'instance-1')).toBe(true)

    const unregisterSecond = registerPanelToastInstance('plugin:a/p', 'instance-2')
    expect(isPanelToastInstanceCurrent('plugin:a/p', 'instance-1')).toBe(false)
    expect(isPanelToastInstanceCurrent('plugin:a/p', 'instance-2')).toBe(true)

    unregisterFirst()
    expect(isPanelToastInstanceCurrent('plugin:a/p', 'instance-2')).toBe(true)

    unregisterSecond()
    expect(isPanelToastInstanceCurrent('plugin:a/p', 'instance-2')).toBe(false)
  })
})
