import { describe, expect, it } from 'vitest'
import {
  isHostSessionRoute,
  resolveHostSidebarVisibility,
  shouldShowHostSidebarAutoCollapseSetting
} from './host-sidebar-visibility'

describe('isHostSessionRoute', () => {
  it('matches only workspace session routes that mount Show sidebar', () => {
    const sessionSegments = ['h', '[hostId]', 'session', '[worktreeId]']

    for (const worktreeId of [
      'wt-1',
      'folder:/tmp/a',
      'folder%3A%2Ftmp%2Fa',
      'folder:C:\\Users\\dev\\repo',
      'global-floating-terminal'
    ]) {
      expect(isHostSessionRoute(sessionSegments, worktreeId), worktreeId).toBe(true)
    }

    expect(isHostSessionRoute(sessionSegments, '')).toBe(false)

    for (const segments of [
      ['h', '[hostId]'],
      ['h', '[hostId]', 'tasks'],
      ['h', '[hostId]', 'accounts'],
      ['h', '[hostId]', 'automations'],
      ['h', '[hostId]', 'mcp'],
      ['h', '[hostId]', 'edit'],
      ['h', '[hostId]', 'new-workspace'],
      ['h', '[hostId]', 'group', '[groupId]'],
      ['h', '[hostId]', 'source-control', '[worktreeId]'],
      ['h', '[hostId]', 'files', '[worktreeId]'],
      ['h', '[hostId]', 'files', 'preview', '[worktreeId]'],
      ['h', '[hostId]', 'review', '[worktreeId]'],
      ['h', '[hostId]', 'agent-history', '[worktreeId]'],
      ['h', '[hostId]', '[...page]'],
      ['h', '[hostId]', 'session', '[worktreeId]', 'extra'],
      ['settings'],
      []
    ]) {
      expect(isHostSessionRoute(segments, 'folder:/tmp/a'), segments.join('/')).toBe(false)
      expect(isHostSessionRoute(segments, 'wt-1'), segments.join('/')).toBe(false)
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
