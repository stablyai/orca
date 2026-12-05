// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { ALL_EXECUTION_HOSTS_SCOPE } from '../../../../../shared/execution-host/execution-host'
import { DefaultBranchHiddenNotice } from './DefaultBranchHiddenNotice'
import { SidebarWorktreeListEmptyState } from '../worktree-list/listing/EmptyState'
import { VirtualizedWorktreeViewport } from '../worktree-list/viewport/VirtualizedWorktreeViewport'
import type { VirtualizedWorktreeViewportProps } from '../worktree-list/viewport/viewport-props'
import { PROJECTS_LIST_BOTTOM_INSET_VAR } from './projects-list-bottom-inset'

const TOAST_HEIGHT = 46
const repo = {
  id: 'project',
  path: '/home/project',
  displayName: 'Project',
  badgeColor: 'auto',
  addedAt: 1
}

function emptyViewportProps(): VirtualizedWorktreeViewportProps {
  return {
    toggleGroup: vi.fn(),
    handleCreateForRepo: vi.fn(),
    handleOpenRepoSettings: vi.fn(),
    handleOpenWorktreeVisibility: vi.fn(),
    handleShowImportedWorktrees: vi.fn(),
    handleKeepImportedWorktreesHidden: vi.fn(),
    handleOpenSuppressExternalWorktreeInbox: vi.fn(),
    handleRemoveProject: vi.fn(),
    handleCreateGroupFromRepo: vi.fn(),
    handleMoveProjectToGroup: vi.fn(),
    handleRemoveProjectFromGroup: vi.fn(),
    handleRenameProjectGroup: vi.fn(),
    handleDeleteProjectGroup: vi.fn(),
    handleCreateFolderWorkspace: vi.fn(),
    clearPendingRevealWorktreeId: vi.fn(),
    clearPendingRevealSidebarRow: vi.fn(),
    onSelectionGesture: vi.fn(),
    onImmediateWorktreeActivate: vi.fn(),
    onContextMenuSelect: vi.fn(),
    onReorderHostSections: vi.fn(),
    onHostDragActiveChange: vi.fn(),
    onMoveWorktreeToStatus: vi.fn(),
    onMoveWorktreesToStatus: vi.fn(),
    onMoveWorktreesToStatusAtIndex: vi.fn(),
    onPinWorktree: vi.fn(),
    onPinWorktrees: vi.fn(),
    onDropWorktreesOnWorkspaceBoard: vi.fn(),
    onWorkspaceBoardDragPreviewStart: vi.fn(),
    onWorkspaceBoardDragPreviewCommit: vi.fn(),
    onWorkspaceBoardDragPreviewCancel: vi.fn(),
    onReorderWorktrees: vi.fn(),

    rows: [],
    activeWorktreeId: null,
    activeWorkspaceExecutionHostId: null,
    currentWorktreeId: null,
    groupBy: 'repo',
    pinnedDisplayPolicy: 'single-location',
    projectOrderBy: 'manual',
    collapsedGroups: new Set(),
    importedWorktreeCardActionState: new Map(),
    newExternalWorktreeInboxActionState: new Map(),
    activeModal: 'none',
    pendingRevealWorktree: null,
    pendingRevealSidebarRow: null,
    agentSendTargetWorktreeId: null,
    worktrees: [],
    folderWorkspaces: [],
    selectedWorktreeIds: new Set(),
    selectedWorktrees: [],
    repoMap: new Map(),
    defaultHostId: 'local',
    worktreeMap: new Map(),
    worktreeLineageById: {},
    childrenByParentIdentity: new Map(),
    allRepoIds: [],
    prCache: null,
    hostedReviewCache: null,
    workspaceStatuses: [],
    workspaceBoardOpen: false,
    shouldShowWorkspaceBoardDropIndicator: () => false,
    scrollOffsetRef: { current: 0 },
    scrollAnchorRef: { current: null }
  }
}

beforeEach(() => {
  vi.stubGlobal('api', { ui: { set: vi.fn().mockResolvedValue({}) } })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly callback: () => void) {}
      // Only the toast layer reports a size; other observers in the viewport stay idle.
      observe(target: Element): void {
        if (target.hasAttribute('data-default-branch-toast-layer')) {
          this.callback()
        }
      }
      unobserve(): void {}
      disconnect(): void {}
    }
  )
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return this.hasAttribute('data-default-branch-toast-layer') ? TOAST_HEIGHT : 0
  })
  useAppStore.setState({
    repos: [repo],
    worktreesByRepo: {
      [repo.id]: [
        makeWorktree({
          id: 'project::/main',
          repoId: repo.id,
          branch: 'refs/heads/main',
          isMainWorktree: true
        }),
        makeWorktree({ id: 'project::/feature', repoId: repo.id, branch: 'refs/heads/feature' })
      ]
    },
    persistedUIReady: true,
    hideDefaultBranchWorkspace: true,
    defaultBranchHiddenNoticeSeen: false,
    hideCliCreatedWorkspaces: false,
    showSleepingWorkspaces: true,
    visibleWorkspaceHostIds: null,
    workspaceHostScope: ALL_EXECUTION_HOSTS_SCOPE,
    workspaceOptionsHint: null
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function slotInset(): string {
  const slot = document.querySelector<HTMLElement>('[data-sidebar-projects-list]')
  return slot?.style.getPropertyValue(PROJECTS_LIST_BOTTOM_INSET_VAR) ?? ''
}

function scrollerEndsWithSpacer(scroller: Element | null): boolean {
  return scroller?.lastElementChild?.hasAttribute('data-projects-list-scroll-end-spacer') ?? false
}

describe('Projects list clearance under the default-branch toast', () => {
  it('publishes the toast height while shown and gives every list scroller a matching end spacer', () => {
    render(
      <div data-sidebar-projects-list="">
        <VirtualizedWorktreeViewport {...emptyViewportProps()} />
        <SidebarWorktreeListEmptyState hasFilters onClearFilters={() => {}} />
        <DefaultBranchHiddenNotice />
      </div>
    )
    expect(slotInset()).toBe(`${TOAST_HEIGHT}px`)
    expect(scrollerEndsWithSpacer(document.querySelector('[data-worktree-sidebar]'))).toBe(true)
    const emptyScroller = screen.getByText('Clear Filters').closest('.overflow-y-auto')
    expect(scrollerEndsWithSpacer(emptyScroller)).toBe(true)

    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    })
    expect(slotInset()).toBe('')
  })
})
