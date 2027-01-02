import { describe, expect, it } from 'vitest'
import {
  parseRightSidebarWidthByPanel,
  parseWindowChromeUIState
} from '#shared/ui-chrome/window-chrome-ui-state-parse'
import {
  changedRightSidebarPanelWidths,
  panelWidthsChangedSinceBaseline,
  panelWidthsForWrite
} from '@/web/preload-api/preferences/web-new-host-ui-keys'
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

  it('keeps an explicitly empty record as a secondary-window mask', () => {
    expect(parseRightSidebarWidthByPanel({})).toEqual({})
    expect(
      parseWindowChromeUIState({ rightSidebarWidthByPanel: {} })?.rightSidebarWidthByPanel
    ).toEqual({})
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

describe('changedRightSidebarPanelWidths', () => {
  it('sends only widths that differ from the write baseline', () => {
    expect(
      changedRightSidebarPanelWidths(
        { explorer: 300, 'bot-activity': 500 },
        { explorer: 300, 'bot-activity': 400 }
      )
    ).toEqual({ 'bot-activity': 500 })
    expect(changedRightSidebarPanelWidths({ explorer: 300 }, { explorer: 300 })).toBeUndefined()
    expect(changedRightSidebarPanelWidths({ explorer: 300 }, undefined)).toEqual({ explorer: 300 })
  })
})

describe('panelWidthsChangedSinceBaseline', () => {
  it('drops cached widths a resize-only write did not change', () => {
    // Web loads Explorer=300, Bot=400; desktop saves Explorer=600; web resizes Bot to 500.
    const cached = { explorer: 300, 'bot-activity': 400 }
    const baseline = { explorer: 300, 'bot-activity': 400 }
    const wire = { rightSidebarWidthByPanel: { ...cached, 'bot-activity': 500 }, uiZoomLevel: 1 }
    const filtered = panelWidthsChangedSinceBaseline(wire, baseline)
    expect(filtered.rightSidebarWidthByPanel).toEqual({ 'bot-activity': 500 })
    expect(filtered.uiZoomLevel).toBe(1)
  })

  it('drops the key when no panel width changed and keeps other fields', () => {
    const filtered = panelWidthsChangedSinceBaseline(
      { rightSidebarWidthByPanel: { explorer: 300 }, uiZoomLevel: 1 },
      { explorer: 300 }
    )
    expect(filtered).toEqual({ uiZoomLevel: 1 })
    expect('rightSidebarWidthByPanel' in filtered).toBe(false)
  })
})

describe('panelWidthsForWrite', () => {
  it('keeps the complete map on desktop writes and filters only paired web clients', () => {
    const write = {
      rightSidebarWidthByPanel: { explorer: 300, 'bot-activity': 500 },
      uiZoomLevel: 1
    }
    const baseline = { explorer: 300, 'bot-activity': 400 }
    expect(panelWidthsForWrite(write, baseline, false)).toBe(write)
    expect(panelWidthsForWrite(write, baseline, true)).toEqual({
      rightSidebarWidthByPanel: { 'bot-activity': 500 },
      uiZoomLevel: 1
    })
  })
})
