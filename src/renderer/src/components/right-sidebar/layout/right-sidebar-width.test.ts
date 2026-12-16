import { describe, expect, it } from 'vitest'
import { resolveRightSidebarSize } from '../../../../../shared/ui-chrome/sidebar-size'
import { selectRightSidebarOccupiedWidth } from './right-sidebar-width'

describe('selectRightSidebarOccupiedWidth', () => {
  const layout: Omit<Parameters<typeof selectRightSidebarOccupiedWidth>[0], 'activityBarPosition'> =
    {
      activeView: 'terminal',
      sidebarOpen: true,
      sidebarWidth: 380,
      settings: { experimentalAppRail: false, appRailAutoHide: false }
    }

  it('leaves room for the chat beside an open left sidebar', () => {
    const occupied = selectRightSidebarOccupiedWidth({ ...layout, activityBarPosition: 'top' })
    expect(occupied).toBe(380)
    const panel = resolveRightSidebarSize({
      position: 'right',
      savedSize: 1100,
      viewportSize: 1440,
      occupiedWidth: occupied
    })
    expect(panel.size).toBe(740)
  })

  it('counts the side activity bar', () => {
    expect(selectRightSidebarOccupiedWidth({ ...layout, activityBarPosition: 'side' })).toBe(420)
  })
})
