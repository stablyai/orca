import { describe, expect, it } from 'vitest'
import { selectLeftColumnWidth } from './app-rail-layout'

type LayoutState = Parameters<typeof selectLeftColumnWidth>[0]

function state(overrides: Partial<LayoutState> = {}): LayoutState {
  return {
    activeView: 'terminal',
    sidebarOpen: true,
    sidebarWidth: 380,
    settings: { experimentalAppRail: false, appRailAutoHide: false },
    appRailPreview: null,
    appRailIntroStage: null,
    ...overrides
  }
}

describe('selectLeftColumnWidth', () => {
  it('is the open workspace list alone with the rail off', () => {
    expect(selectLeftColumnWidth(state())).toBe(380)
    expect(selectLeftColumnWidth(state({ sidebarOpen: false }))).toBe(0)
  })

  it('adds the rail when it is on and not auto-hidden', () => {
    expect(
      selectLeftColumnWidth(
        state({ settings: { experimentalAppRail: true, appRailAutoHide: false } })
      )
    ).toBe(420)
    expect(
      selectLeftColumnWidth(
        state({ settings: { experimentalAppRail: true, appRailAutoHide: true } })
      )
    ).toBe(380)
  })

  it('drops the list when a rail page or settings hides it', () => {
    expect(
      selectLeftColumnWidth(
        state({
          activeView: 'automations',
          settings: { experimentalAppRail: true, appRailAutoHide: false }
        })
      )
    ).toBe(40)
    expect(selectLeftColumnWidth(state({ activeView: 'settings' }))).toBe(0)
  })
})
