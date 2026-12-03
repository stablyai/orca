import { describe, expect, it } from 'vitest'
import {
  resolveHostSidebarVisibility,
  shouldShowHostSidebarAutoCollapseSetting
} from './host-sidebar-visibility'

describe('resolveHostSidebarVisibility', () => {
  it('allows auto-collapse on first selection from the host placeholder while keeping the placeholder visible', () => {
    expect(
      resolveHostSidebarVisibility({
        showSidebar: true,
        detailHasContent: false,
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

    // If selection sets sidebarOpen false before detail mounts, the placeholder stays visible until detail opens.
    expect(
      resolveHostSidebarVisibility({
        showSidebar: true,
        detailHasContent: false,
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

  it('hides the sidebar and exposes reveal once detail content is open and sidebarOpen is false', () => {
    expect(
      resolveHostSidebarVisibility({
        showSidebar: true,
        detailHasContent: true,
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
        detailHasContent: true,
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
        detailHasContent: true,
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
        detailHasContent: true,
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
