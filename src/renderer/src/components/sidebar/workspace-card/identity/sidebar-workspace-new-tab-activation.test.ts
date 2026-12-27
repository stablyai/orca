import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'

type FakeState = {
  activeView: string
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId: string | null
  pendingWorktreeCreations: Record<string, unknown>
}

const mocks = vi.hoisted(() => {
  const state: FakeState = {
    activeView: 'terminal',
    activeWorktreeId: null,
    activeWorkspaceExecutionHostId: null,
    pendingWorktreeCreations: {}
  }
  return { state, activateWorktree: vi.fn(), activateFolder: vi.fn(), resumeVm: vi.fn() }
})

vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => mocks.state }
}))
vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealWorktreeWithOutcome: mocks.activateWorktree,
  activateAndRevealFolderWorkspaceWithOutcome: mocks.activateFolder
}))
vi.mock('@/lib/workspace/activation/sidebar-worktree-activation', () => ({
  resumeEphemeralVmWorkspace: mocks.resumeVm
}))
vi.mock('@/diagnostics/crash-reporting/crash-breadcrumb-recorder', () => ({
  recordRendererCrashBreadcrumb: vi.fn()
}))

import {
  activateWorktreeForSidebarNewTab,
  canShowWorkspaceNewTabQuickAction,
  isWorkspaceIdActiveOnOtherHost,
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
    showDeleteQuickAction: false,
    workspaceIdActiveOnOtherHost: false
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

  it('hides while the same worktree ID is active on another host, so the menu never shows that host', () => {
    expect(canShowWorkspaceNewTabQuickAction({ ...base, workspaceIdActiveOnOtherHost: true })).toBe(
      false
    )
  })
})

describe('isWorkspaceIdActiveOnOtherHost', () => {
  const card = makeWorktree({ id: 'repo-1::/wt/b', repoId: 'repo-1', hostId: 'ssh:box' })

  it('flags the same worktree ID active on a different host', () => {
    expect(
      isWorkspaceIdActiveOnOtherHost(card, 'ssh:box', { worktreeId: card.id, hostId: 'ssh:other' })
    ).toBe(true)
  })

  it('does not flag the card host, another workspace, or an unnamed active host', () => {
    expect(
      isWorkspaceIdActiveOnOtherHost(card, 'ssh:box', { worktreeId: card.id, hostId: 'ssh:box' })
    ).toBe(false)
    expect(
      isWorkspaceIdActiveOnOtherHost(card, 'ssh:box', {
        worktreeId: 'repo-1::/wt/a',
        hostId: 'ssh:other'
      })
    ).toBe(false)
    expect(
      isWorkspaceIdActiveOnOtherHost(card, 'ssh:box', { worktreeId: card.id, hostId: null })
    ).toBe(false)
  })

  it('treats the runtime host serving this SSH worktree as the same machine', () => {
    const served = makeWorktree({
      id: 'repo-1::/wt/b',
      repoId: 'repo-1',
      hostId: 'ssh:box',
      runtimeOwnerEnvironmentId: 'env-1'
    })
    expect(
      isWorkspaceIdActiveOnOtherHost(served, 'ssh:box', {
        worktreeId: served.id,
        hostId: 'runtime:env-1'
      })
    ).toBe(false)
  })
})

describe('resolveSidebarNewTabGroupId', () => {
  it('prefers active group, then first workspace group, then worktreeId fallback', () => {
    expect(resolveSidebarNewTabGroupId('grp-active', 'grp-first', 'wt1')).toBe('grp-active')
    expect(resolveSidebarNewTabGroupId(undefined, 'grp-first', 'wt1')).toBe('grp-first')
    expect(resolveSidebarNewTabGroupId(undefined, undefined, 'wt1')).toBe('wt1')
  })
})

describe('activateWorktreeForSidebarNewTab', () => {
  const worktree = makeWorktree({ id: 'repo-1::/wt/b', repoId: 'repo-1', hostId: 'ssh:box' })

  beforeEach(() => {
    mocks.state = {
      activeView: 'terminal',
      activeWorktreeId: 'repo-1::/wt/a',
      activeWorkspaceExecutionHostId: null,
      pendingWorktreeCreations: {}
    }
    mocks.activateWorktree.mockReset()
    mocks.activateFolder.mockReset()
    mocks.resumeVm.mockReset()
  })

  it('skips activation only when the active host matches the card host exactly', () => {
    mocks.state.activeWorktreeId = worktree.id
    mocks.state.activeWorkspaceExecutionHostId = 'ssh:box'

    expect(activateWorktreeForSidebarNewTab({ worktree, repo: undefined })).toBe(true)
    expect(mocks.activateWorktree).not.toHaveBeenCalled()
  })

  it('does not treat a null active host as matching a card with a host', () => {
    mocks.state.activeWorktreeId = worktree.id
    mocks.state.activeWorkspaceExecutionHostId = null
    mocks.activateWorktree.mockImplementation(() => {
      mocks.state.activeWorkspaceExecutionHostId = 'ssh:box'
      return { opened: { primaryTabId: null } }
    })

    expect(activateWorktreeForSidebarNewTab({ worktree, repo: undefined })).toBe(true)
    expect(mocks.activateWorktree).toHaveBeenCalledWith(
      worktree.id,
      expect.objectContaining({ executionHostId: 'ssh:box' })
    )
  })

  it('stops when a pending worktree only shows its setup view and stays inactive', () => {
    mocks.state.pendingWorktreeCreations = {
      'create-1': { creationId: 'create-1', status: 'creating', worktreeId: worktree.id }
    }
    const onActivate = vi.fn()
    mocks.activateWorktree.mockReturnValue({ opened: { primaryTabId: null } })

    expect(activateWorktreeForSidebarNewTab({ worktree, repo: undefined, onActivate })).toBe(false)
    expect(mocks.state.activeWorktreeId).toBe('repo-1::/wt/a')
    expect(onActivate).not.toHaveBeenCalled()
  })

  it('stops when the pending worktree ID is active only on another host', () => {
    mocks.state.pendingWorktreeCreations = {
      'create-1': { creationId: 'create-1', status: 'creating', worktreeId: worktree.id }
    }
    mocks.state.activeWorktreeId = worktree.id
    mocks.state.activeWorkspaceExecutionHostId = 'ssh:other'
    const onActivate = vi.fn()
    mocks.activateWorktree.mockReturnValue({ opened: { primaryTabId: null } })

    expect(activateWorktreeForSidebarNewTab({ worktree, repo: undefined, onActivate })).toBe(false)
    expect(mocks.activateWorktree).toHaveBeenCalled()
    expect(onActivate).not.toHaveBeenCalled()
  })

  it('allows creation once a pending worktree became the active workspace', () => {
    mocks.state.pendingWorktreeCreations = {
      'create-1': { creationId: 'create-1', status: 'creating', worktreeId: worktree.id }
    }
    mocks.activateWorktree.mockImplementation(() => {
      mocks.state.activeWorktreeId = worktree.id
      mocks.state.activeWorkspaceExecutionHostId = 'ssh:box'
      return { opened: { primaryTabId: null } }
    })

    expect(activateWorktreeForSidebarNewTab({ worktree, repo: undefined })).toBe(true)
  })
})
