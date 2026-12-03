import { describe, expect, it } from 'vitest'
import {
  isHostSessionPathname,
  resolveHostSidebarVisibility,
  shouldShowHostSidebarAutoCollapseSetting
} from './host-sidebar-visibility'

describe('isHostSessionPathname', () => {
  it('matches only workspace session routes that mount Show sidebar', () => {
    expect(isHostSessionPathname('/h/host-1/session/wt-1')).toBe(true)
    expect(isHostSessionPathname('/h/host%201/session/folder%3A%2Ftmp%2Fa')).toBe(true)

    for (const pathname of [
      '/h/host-1',
      '/h/host-1/session/',
      '/h/host-1/tasks',
      '/h/host-1/source-control/wt-1',
      '/h/host-1/files/wt-1',
      '/h/host-1/review/wt-1',
      '/h/host-1/agent-history/wt-1'
    ]) {
      expect(isHostSessionPathname(pathname), pathname).toBe(false)
    }
  })
})

describe('resolveHostSidebarVisibility', () => {
  it('allows auto-collapse on first selection from non-collapsible routes while keeping them visible', () => {
    expect(
      resolveHostSidebarVisibility({
        showSidebar: true,
        detailCanCollapse: false,
        foldSidebarWidth: null,
        sidebarOpen: true,
        autoCollapseOnSelect: true
      })
    ).toEqual({
      visible: true,
      canHideManually: false,
      canAutoCollapseOnSelect: true,
      canReveal: false
    })

    // Non-session routes (placeholder, source control, tasks) stay visible even if sidebarOpen is false.
    expect(
      resolveHostSidebarVisibility({
        showSidebar: true,
        detailCanCollapse: false,
        foldSidebarWidth: null,
        sidebarOpen: false,
        autoCollapseOnSelect: true
      })
    ).toEqual({
      visible: true,
      canHideManually: false,
      canAutoCollapseOnSelect: true,
      canReveal: false
    })
  })

  it('hides the sidebar and exposes reveal once a session detail route is open and sidebarOpen is false', () => {
    expect(
      resolveHostSidebarVisibility({
        showSidebar: true,
        detailCanCollapse: true,
        foldSidebarWidth: null,
        sidebarOpen: false,
        autoCollapseOnSelect: true
      })
    ).toEqual({
      visible: false,
      canHideManually: true,
      canAutoCollapseOnSelect: true,
      canReveal: true
    })
  })

  it('keeps the sidebar pinned and disables auto-collapse in vertical book fold posture', () => {
    expect(
      resolveHostSidebarVisibility({
        showSidebar: true,
        detailCanCollapse: true,
        foldSidebarWidth: 420,
        sidebarOpen: false,
        autoCollapseOnSelect: true
      })
    ).toEqual({
      visible: true,
      canHideManually: false,
      canAutoCollapseOnSelect: false,
      canReveal: false
    })
  })

  it('disables auto-collapse when the preference is off while keeping manual hide available', () => {
    expect(
      resolveHostSidebarVisibility({
        showSidebar: true,
        detailCanCollapse: true,
        foldSidebarWidth: null,
        sidebarOpen: true,
        autoCollapseOnSelect: false
      })
    ).toEqual({
      visible: true,
      canHideManually: true,
      canAutoCollapseOnSelect: false,
      canReveal: false
    })
  })

  it('disables every sidebar control when the wide host sidebar is not shown here', () => {
    expect(
      resolveHostSidebarVisibility({
        showSidebar: false,
        detailCanCollapse: true,
        foldSidebarWidth: null,
        sidebarOpen: false,
        autoCollapseOnSelect: true
      })
    ).toEqual({
      visible: false,
      canHideManually: false,
      canAutoCollapseOnSelect: false,
      canReveal: false
    })
  })
})

describe('shouldShowHostSidebarAutoCollapseSetting', () => {
  const base = {
    isWideLayout: false,
    isTabletLayout: false,
    isTabletScreen: false,
    hasFoldDivision: false,
    autoCollapseEnabled: false
  }

  it('hides the toggle on regular smartphones', () => {
    expect(shouldShowHostSidebarAutoCollapseSetting(base)).toBe(false)
  })

  it('shows the toggle on wide, tablet, foldable, or already-enabled contexts', () => {
    expect(shouldShowHostSidebarAutoCollapseSetting({ ...base, isWideLayout: true })).toBe(true)
    expect(shouldShowHostSidebarAutoCollapseSetting({ ...base, isTabletLayout: true })).toBe(true)
    expect(shouldShowHostSidebarAutoCollapseSetting({ ...base, isTabletScreen: true })).toBe(true)
    expect(shouldShowHostSidebarAutoCollapseSetting({ ...base, hasFoldDivision: true })).toBe(true)
    expect(shouldShowHostSidebarAutoCollapseSetting({ ...base, autoCollapseEnabled: true })).toBe(
      true
    )
  })
})
