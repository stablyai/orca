import { describe, expect, it } from 'vitest'
import { hiddenPanelHoldsQuit } from './tray-agent-panel-quit-release'

function win(state: { visible?: boolean; destroyed?: boolean } = {}) {
  return { isVisible: () => state.visible === true, isDestroyed: () => state.destroyed === true }
}

describe('hiddenPanelHoldsQuit', () => {
  it('releases a hidden panel once every other window has closed', () => {
    const panel = win()
    expect(hiddenPanelHoldsQuit(panel, [panel, win({ destroyed: true })])).toBe(true)
  })

  it('keeps the panel while another window is open', () => {
    const panel = win()
    expect(hiddenPanelHoldsQuit(panel, [panel, win({ visible: true })])).toBe(false)
  })

  it('keeps a panel the user has open', () => {
    const panel = win({ visible: true })
    expect(hiddenPanelHoldsQuit(panel, [panel])).toBe(false)
  })

  it('has nothing to release without a panel', () => {
    expect(hiddenPanelHoldsQuit(null, [])).toBe(false)
  })
})
