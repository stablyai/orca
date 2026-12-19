import { describe, expect, it } from 'vitest'
import {
  canShowWorkspaceNewTabQuickAction,
  resolveSidebarNewTabGroupId
} from './sidebar-workspace-new-tab-activation'

describe('canShowWorkspaceNewTabQuickAction', () => {
  const base = {
    affiliateListMode: false,
    compactLine: false,
    isWindowMarker: false,
    isDeleting: false,
    isRenaming: false,
    isArchived: false,
    isRuntimeUnreachable: false,
    showDeleteQuickAction: false
  }

  it('allows ordinary workspace cards and hides for non-actionable or Option-delete states', () => {
    expect(canShowWorkspaceNewTabQuickAction(base)).toBe(true)
    expect(canShowWorkspaceNewTabQuickAction({ ...base, showDeleteQuickAction: true })).toBe(false)
    expect(canShowWorkspaceNewTabQuickAction({ ...base, isWindowMarker: true })).toBe(false)
    expect(canShowWorkspaceNewTabQuickAction({ ...base, affiliateListMode: true })).toBe(false)
    expect(canShowWorkspaceNewTabQuickAction({ ...base, compactLine: true })).toBe(false)
    expect(canShowWorkspaceNewTabQuickAction({ ...base, isDeleting: true })).toBe(false)
    expect(canShowWorkspaceNewTabQuickAction({ ...base, isRenaming: true })).toBe(false)
    expect(canShowWorkspaceNewTabQuickAction({ ...base, isArchived: true })).toBe(false)
    expect(canShowWorkspaceNewTabQuickAction({ ...base, isRuntimeUnreachable: true })).toBe(false)
  })
})

describe('resolveSidebarNewTabGroupId', () => {
  it('prefers active group, then first workspace group, then worktreeId fallback', () => {
    expect(resolveSidebarNewTabGroupId('grp-active', 'grp-first', 'wt1')).toBe('grp-active')
    expect(resolveSidebarNewTabGroupId(undefined, 'grp-first', 'wt1')).toBe('grp-first')
    expect(resolveSidebarNewTabGroupId(undefined, undefined, 'wt1')).toBe('wt1')
  })
})
