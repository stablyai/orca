// @vitest-environment happy-dom
import type React from 'react'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { WorkspaceSpaceWorktree } from '../../../../../../shared/workspace-disk-space/workspace-space-types'
import { useAppStore } from '../../../../store/index'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { workspaceIdentityOf } from '../../../../../../shared/window-ownership/window-claims'
import type { OtherWindowTabOverview } from '../../../../../../shared/window-ownership/window-ownership-contracts'
import { useWorkspaceSpaceManagerPanel } from './use-workspace-space-manager-panel'

const mocks = vi.hoisted(() => {
  const shown: { title?: string; description?: React.ReactNode } = {}
  return {
    shown,
    dismiss: vi.fn(),
    show: (title: string, options?: { description?: React.ReactNode }) => {
      shown.title = title
      shown.description = options?.description
    },
    removeWorktree: vi.fn(async () => ({ ok: true as const })),
    setInspectedWorktreeId: vi.fn(),
    setSelectedIds: vi.fn(),
    setTreemapZoomWorktreeId: vi.fn(),
    removeWorkspaceSpaceWorktrees: vi.fn()
  }
})
vi.mock('sonner', () => ({
  toast: {
    error: mocks.show,
    success: mocks.show,
    info: mocks.show,
    dismiss: mocks.dismiss
  }
}))
vi.mock('./use-workspace-space-manager-bindings', () => ({
  useWorkspaceSpaceManagerBindings: () => ({
    cancelWorkspaceSpaceScan: vi.fn(),
    refreshWorkspaceSpace: vi.fn(async () => null),
    removeWorkspaceSpaceWorktrees: mocks.removeWorkspaceSpaceWorktrees,
    removeWorktree: mocks.removeWorktree,
    setInspectedWorktreeId: mocks.setInspectedWorktreeId,
    setSelectedIds: mocks.setSelectedIds,
    setSortDirection: vi.fn(),
    setSortKey: vi.fn(),
    setTreemapZoomWorktreeId: mocks.setTreemapZoomWorktreeId,
    sortKey: 'size'
  })
}))
vi.mock('../decisions/use-workspace-space-decision-projection', () => ({
  useWorkspaceSpaceDecisionProjection: () => ({})
}))
vi.mock('../decisions/use-workspace-space-git-refresh-action', () => ({
  useWorkspaceSpaceGitRefreshAction: () => vi.fn()
}))
vi.mock('./use-workspace-space-manager-projection', () => ({
  useWorkspaceSpaceManagerProjection: () => ({
    allVisibleSelected: false,
    selectedDeletableRows: [],
    visibleDeletableIdentities: []
  })
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  mocks.shown.title = undefined
  mocks.shown.description = undefined
  vi.unstubAllGlobals()
  useAppStore.setState({ worktreesByRepo: {} })
})

const ID = 'web::/work/web-feature'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the panel reads only the row's id and host.
const row = { id: ID, repoId: 'web', path: '/work/web-feature', hostId: 'local' } as Worktree
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the panel reads only the row's id, host and display name.
const worktree = {
  worktreeId: ID,
  repoId: 'web',
  executionHostId: 'local',
  displayName: 'web-feature'
} as WorkspaceSpaceWorktree
const TAB: OtherWindowTabOverview = {
  windowKey: 'win-2',
  hostId: 'local',
  workspaceKey: ID,
  tabId: 'tab-1',
  entityId: 'file-1',
  groupId: 'group-1',
  contentType: 'editor',
  title: 'notes.md',
  secondaryText: 'docs/notes.md',
  filePath: '/work/web-feature/docs/notes.md',
  isDirty: true,
  createdAt: 0
}

function prepare(tabs: OtherWindowTabOverview[]) {
  vi.stubGlobal('api', {
    ownership: { listOtherWindowTabs: async () => tabs },
    workspaceSpace: { requestWorktreeRefresh: vi.fn() }
  })
  setWindowOwnershipSnapshot(
    {
      claims: [],
      ownerByWorkspace: {},
      splitByWorkspace: {
        [workspaceIdentityOf('local', ID)]: [{ windowKey: 'win-2', tabIds: ['tab-1'] }]
      }
    },
    { hydrated: true }
  )
  useAppStore.setState({ worktreesByRepo: { web: [{ ...row, instanceId: 'refused' }] } })
}

it('refuses Space panel Force Delete while another window holds unsaved text', async () => {
  prepare([TAB])
  const { result } = renderHook(() => useWorkspaceSpaceManagerPanel())
  act(() => {
    void result.current.forceDeleteWorktree(worktree)
  })
  await waitFor(() =>
    expect(mocks.shown.title).toBe('Save or close 1 unsaved file in web-feature first')
  )
  expect(mocks.removeWorktree).not.toHaveBeenCalled()
})

it('still force deletes when the other window has no unsaved text in the workspace', async () => {
  prepare([{ ...TAB, isDirty: false }])
  const { result } = renderHook(() => useWorkspaceSpaceManagerPanel())
  act(() => {
    void result.current.forceDeleteWorktree(worktree)
  })
  await waitFor(() => expect(mocks.removeWorktree).toHaveBeenCalledTimes(1))
  expect(mocks.removeWorktree).toHaveBeenCalledWith({ id: ID, executionHostId: 'local' }, true, {
    allowUnverifiedPtyStop: true
  })
})
