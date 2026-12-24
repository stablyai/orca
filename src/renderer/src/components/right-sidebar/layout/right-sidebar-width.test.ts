import { describe, expect, it } from 'vitest'
import { clampRightSidebarPanelWidth, selectRightSidebarOccupiedWidth } from './right-sidebar-width'

describe('selectRightSidebarOccupiedWidth', () => {
  const layout: Omit<Parameters<typeof selectRightSidebarOccupiedWidth>[0], 'activityBarPosition'> =
    {
      activeView: 'terminal',
      sidebarOpen: true,
      sidebarWidth: 380,
      settings: { experimentalAppRail: false, appRailAutoHide: false },
      appRailPreview: null,
      appRailIntroStage: null
    }

  it('leaves room for the chat beside an open left sidebar', () => {
    const occupied = selectRightSidebarOccupiedWidth({ ...layout, activityBarPosition: 'top' })
    expect(occupied).toBe(380)
    expect(clampRightSidebarPanelWidth(1100, 1440, occupied)).toBe(740)
  })

  it('counts the side activity bar', () => {
    expect(selectRightSidebarOccupiedWidth({ ...layout, activityBarPosition: 'side' })).toBe(420)
  })
})
