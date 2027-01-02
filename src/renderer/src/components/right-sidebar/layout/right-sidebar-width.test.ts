import { describe, expect, it } from 'vitest'
import {
  parseRightSidebarWidthByPanel,
  parseWindowChromeUIState
} from '#shared/ui-chrome/window-chrome-ui-state-parse'
import { clampRightSidebarPanelWidth, selectRightSidebarPanelWidth } from './right-sidebar-width'

describe('selectRightSidebarPanelWidth', () => {
  it('keeps Bot Home and File Explorer widths apart', () => {
    const state = {
      rightSidebarWidth: 280,
      rightSidebarWidthByPanel: { 'bot-activity': 520, explorer: 260 }
    }
    expect(selectRightSidebarPanelWidth(state, 'bot-activity')).toBe(520)
    expect(selectRightSidebarPanelWidth(state, 'explorer')).toBe(260)
  })

  it('falls back to the shared width for a panel never sized', () => {
    expect(selectRightSidebarPanelWidth({ rightSidebarWidth: 280 }, 'checks')).toBe(280)
    expect(
      selectRightSidebarPanelWidth(
        { rightSidebarWidth: 280, rightSidebarWidthByPanel: {} },
        'checks'
      )
    ).toBe(280)
  })
})

describe('parseRightSidebarWidthByPanel', () => {
  it('clamps stored widths like the shared width and drops malformed entries', () => {
    expect(
      parseRightSidebarWidthByPanel({
        'bot-activity': 520,
        explorer: 10,
        checks: 99999,
        broken: 'wide'
      })
    ).toEqual({ 'bot-activity': 520, explorer: 220, checks: 4000 })
    expect(parseRightSidebarWidthByPanel({ explorer: 'wide' })).toBeUndefined()
    expect(parseRightSidebarWidthByPanel(null)).toBeUndefined()
  })

  it('keeps the record on the parsed window chrome state', () => {
    const parsed = parseWindowChromeUIState({
      rightSidebarWidth: 300,
      rightSidebarWidthByPanel: { 'bot-activity': 520 }
    })
    expect(parsed?.rightSidebarWidth).toBe(300)
    expect(parsed?.rightSidebarWidthByPanel).toEqual({ 'bot-activity': 520 })
  })
})

describe('clampRightSidebarPanelWidth', () => {
  it('keeps the minimum and the viewport limit', () => {
    expect(clampRightSidebarPanelWidth(100, 1400, 0)).toBe(220)
    expect(clampRightSidebarPanelWidth(520, 800, 0)).toBe(480)
  })
})
