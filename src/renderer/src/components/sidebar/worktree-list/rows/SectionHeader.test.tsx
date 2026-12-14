// @vitest-environment happy-dom

import { cleanup, fireEvent, render } from '@testing-library/react'
import type { VirtualItem } from '@tanstack/react-virtual'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { projectHostSetupProjectionFromRepos } from '../../../../../../shared/project/host-setup/project-host-setup-projection'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { PINNED_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
import type { GroupHeaderRow } from '../../../../../../shared/sidebar-list/row-types'
import { renderWorktreeSectionHeaderRow } from './SectionHeader'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { buildRows } from '../grouping/build-rows.test-fixture'
import type { SectionHeaderRowContext } from './section-header-row-context'

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function makeHeaderDrag(): SectionHeaderRowContext['headerDrag'] {
  return {
    rootProjectHeaderCountByOccurrenceKey: new Map(),
    rootProjectHeaderSectionEndByKey: new Map(),
    canReorderRepoHeaders: false,
    canReorderProjectGroupHeaders: false,
    rootProjectHeaderKeys: undefined,
    orderedHostIds: [],
    hostDrag: {
      state: { draggingHostId: null, dropIndex: null, dropIndicatorY: null },
      onHandlePointerDown: vi.fn()
    },
    repoDrag: {
      state: { draggingRepoId: null, dropIndex: null, dropIndicatorY: null },
      onHandlePointerDown: vi.fn()
    },
    projectGroupDrag: {
      state: { draggingGroupId: null, dropIndex: null, dropIndicatorY: null },
      onHandlePointerDown: vi.fn()
    },
    sidebarRepoHeaderIdsByBucket: new Map(),
    sidebarProjectGroupHeaderIdsByBucket: new Map(),
    repoHeaderIndexByRepoId: new Map(),
    repoHeaderBucketByRepoId: new Map(),
    projectGroupHeaderIndexByGroupId: new Map(),
    projectGroupHeaderBucketByGroupId: new Map(),
    repoHeaderSectionEndByRepoId: new Map(),
    projectGroupHeaderSectionEndByGroupId: new Map()
  }
}

function makeCtx(overrides: Partial<SectionHeaderRowContext> = {}): SectionHeaderRowContext {
  return {
    groupBy: 'repo',
    collapsedGroups: new Set(),
    workspaceStatuses: [],
    projectGroups: [],
    highlightedRevealRowKey: null,
    dragOverStatus: null,
    pinDragOver: false,
    headerDrag: makeHeaderDrag(),
    getCachedFolderWorkspacePathStatus: () => null,
    toggleGroupWithScrollAnchor: vi.fn(),
    projectActions: {
      getWorktreeVisibilityDefaults: () => undefined,
      onOpenRepoSettings: vi.fn(),
      onOpenWorktreeVisibility: vi.fn(),
      onCreateGroupFromRepo: vi.fn(),
      onMoveProjectToGroup: vi.fn(),
      onRemoveProjectFromGroup: vi.fn(),
      onRemoveProject: vi.fn(),
      onCreateForRepo: vi.fn()
    },
    onRenameProjectGroup: vi.fn(),
    onDeleteProjectGroup: vi.fn(),
    onCreateFolderWorkspace: vi.fn(),
    onWorkspaceStatusDragOver: vi.fn(),
    onWorkspaceStatusDragLeave: vi.fn(),
    onWorkspacePinDragOver: vi.fn(),
    onWorkspacePinDragLeave: vi.fn(),
    onWorkspaceStatusDrop: vi.fn(),
    ...overrides
  }
}

const vItem: VirtualItem = {
  key: 0,
  index: 0,
  start: 0,
  end: 28,
  size: 28,
  lane: 0
}

function renderHeader(args: {
  ctx?: SectionHeaderRowContext
  row: GroupHeaderRow
  collapsibleHeaderKeys?: ReadonlySet<string>
}) {
  return render(
    <TooltipProvider>
      {renderWorktreeSectionHeaderRow({
        ctx: args.ctx ?? makeCtx(),
        row: args.row,
        vItem,
        isActiveStickyHeader: false,
        hasStickyHost: false,
        stickyPush: null,
        hasHeaderTopSpacing: false,
        collapsibleHeaderKeys:
          args.collapsibleHeaderKeys ?? new Set([args.row.collapseKey ?? args.row.key]),
        measureVirtualRowElement: vi.fn()
      })}
    </TooltipProvider>
  )
}

describe('renderWorktreeSectionHeaderRow', () => {
  it('renders the Pinned chevron inline next to the label instead of in trailing actions', () => {
    const toggleGroupWithScrollAnchor = vi.fn()
    const row: GroupHeaderRow = {
      type: 'header',
      key: PINNED_GROUP_KEY,
      count: 2,
      icon: { kind: 'pinned' }
    }

    const { container } = renderHeader({
      ctx: makeCtx({ toggleGroupWithScrollAnchor, collapsedGroups: new Set([PINNED_GROUP_KEY]) }),
      row
    })

    const actions = container.querySelector('[data-repo-header-actions]')
    expect(actions).toBeNull()

    const headerButton = container.querySelector('[role="button"]')
    expect(headerButton?.getAttribute('aria-expanded')).toBe('false')

    const affordance = container.querySelector('[data-repo-header-collapse-affordance]')
    expect(affordance).not.toBeNull()
    expect(affordance?.getAttribute('class')).toContain('group-hover:bg-accent/50')
    expect(affordance?.getAttribute('class')).toContain('group-hover:text-foreground')
    // Collapsed keeps the chevron visible at rest so folded content stays discoverable.
    expect(affordance?.getAttribute('class')).not.toContain('can-hover:opacity-0')
    expect(affordance?.previousElementSibling?.textContent).toBe('Pinned')

    const svg = affordance?.querySelector('svg')
    expect(svg?.getAttribute('class')).toContain('-rotate-90')

    fireEvent.click(affordance!)
    expect(toggleGroupWithScrollAnchor).toHaveBeenCalledTimes(1)
    expect(toggleGroupWithScrollAnchor).toHaveBeenCalledWith(PINNED_GROUP_KEY)
  })

  it('toggles expanded Pinned header once via row click or keyboard and supports pin DnD', () => {
    const toggleGroupWithScrollAnchor = vi.fn()
    const onWorkspacePinDragOver = vi.fn()
    const onWorkspacePinDragLeave = vi.fn()
    const row: GroupHeaderRow = {
      type: 'header',
      key: PINNED_GROUP_KEY,
      collapseKey: 'pinned:host:ssh:box',
      count: 1,
      icon: { kind: 'pinned' }
    }

    const { container } = renderHeader({
      ctx: makeCtx({
        toggleGroupWithScrollAnchor,
        onWorkspacePinDragOver,
        onWorkspacePinDragLeave,
        pinDragOver: true
      }),
      row
    })

    const headerButton = container.querySelector('[data-workspace-pin-drop-target]')
    expect(headerButton?.getAttribute('aria-expanded')).toBe('true')
    expect(headerButton?.getAttribute('class')).toContain('bg-worktree-sidebar-accent')

    const affordance = container.querySelector('[data-repo-header-collapse-affordance]')
    expect(affordance?.querySelector('svg')?.getAttribute('class')).not.toContain('-rotate-90')
    // Expanded hides the chevron until the row is hovered or focused.
    expect(affordance?.getAttribute('class')).toContain('can-hover:opacity-0')
    expect(affordance?.getAttribute('class')).toContain('can-hover:group-hover:opacity-100')

    fireEvent.click(headerButton!)
    fireEvent.keyDown(headerButton!, { key: 'Enter' })
    fireEvent.keyDown(headerButton!, { key: ' ' })
    expect(toggleGroupWithScrollAnchor).toHaveBeenCalledTimes(3)
    expect(toggleGroupWithScrollAnchor).toHaveBeenNthCalledWith(1, 'pinned:host:ssh:box')

    fireEvent.dragOver(headerButton!)
    fireEvent.dragLeave(headerButton!)
    expect(onWorkspacePinDragOver).toHaveBeenCalledTimes(1)
    expect(onWorkspacePinDragLeave).toHaveBeenCalledTimes(1)
  })

  it("shows a bridge folder group's offline state on its header once the bridge is offline", () => {
    const row: GroupHeaderRow = {
      type: 'header',
      key: 'group:g1',
      label: 'notes',
      count: 1,
      icon: { kind: 'project' },
      projectGroup: {
        id: 'g1',
        name: 'notes',
        parentPath: '\\\\wsl.localhost\\Ubuntu\\home\\me\\notes',
        parentGroupId: null,
        createdFrom: 'folder-scan',
        tabOrder: 0,
        isCollapsed: false,
        color: null,
        createdAt: 0,
        updatedAt: 0
      }
    }
    const offlineIndicator = (offline: boolean): Element | null => {
      useAppStore.setState({ wslBridgeOffline: offline })
      const { container, unmount } = renderHeader({ row })
      const found = container.querySelector('[data-repo-wsl-bridge-offline]')
      unmount()
      return found
    }
    expect(offlineIndicator(false)).toBeNull()
    expect(offlineIndicator(true)).not.toBeNull()
  })

  it('keeps the repo header chevron inside trailing header actions', () => {
    const row: GroupHeaderRow = {
      type: 'header',
      key: 'repo:r1',
      label: 'orca',
      count: 1,
      icon: { kind: 'project' },
      repo: {
        id: 'r1',
        path: '/repos/orca',
        displayName: 'orca',
        badgeColor: '#6366f1',
        addedAt: 0
      }
    }

    const { container } = renderHeader({ row })

    const actions = container.querySelector('[data-repo-header-actions]')
    const affordance = container.querySelector('[data-repo-header-collapse-affordance]')
    expect(actions).not.toBeNull()
    expect(affordance).not.toBeNull()
    expect(actions?.contains(affordance!)).toBe(true)
  })

  it('does not expose role=button, tabIndex, or keyboard interception on empty non-collapsible headers', () => {
    const toggleGroupWithScrollAnchor = vi.fn()
    const row: GroupHeaderRow = {
      type: 'header',
      key: 'repo:empty',
      label: 'empty-repo',
      count: 0,
      icon: { kind: 'project' },
      repo: {
        id: 'empty',
        path: '/repos/empty',
        displayName: 'empty-repo',
        badgeColor: '#6366f1',
        addedAt: 0
      }
    }

    const { container } = renderHeader({
      ctx: makeCtx({ toggleGroupWithScrollAnchor }),
      row,
      collapsibleHeaderKeys: new Set()
    })

    const header = container.querySelector('[data-repo-header-id]')
    expect(header).not.toBeNull()
    expect(header?.getAttribute('role')).toBeNull()
    expect(header?.getAttribute('tabindex')).toBeNull()
    expect(container.querySelector('[role="button"]')).toBeNull()

    const enterNotPrevented = fireEvent.keyDown(header!, { key: 'Enter' })
    const spaceNotPrevented = fireEvent.keyDown(header!, { key: ' ' })
    expect(enterNotPrevented).toBe(true)
    expect(spaceNotPrevented).toBe(true)
    expect(toggleGroupWithScrollAnchor).not.toHaveBeenCalled()
  })

  it('names an empty host-labelled header as a group so its aria-label stays valid without button semantics', () => {
    const row: GroupHeaderRow = {
      type: 'header',
      key: 'repo:empty',
      label: 'empty-repo',
      count: 0,
      icon: { kind: 'project' },
      repo: {
        id: 'empty',
        path: '/repos/empty',
        displayName: 'empty-repo',
        badgeColor: '#6366f1',
        addedAt: 0
      }
    }

    const { container } = renderHeader({
      ctx: makeCtx({
        projectHeaderHostContexts: new Map([
          ['repo:empty', { hostId: 'runtime:env1', label: 'Build box', detail: 'Paired server' }]
        ])
      }),
      row,
      collapsibleHeaderKeys: new Set()
    })

    const header = container.querySelector('[data-repo-header-id]')
    expect(header?.getAttribute('role')).toBe('group')
    expect(header?.getAttribute('aria-label')).toBe('empty-repo — Build box')
    expect(header?.getAttribute('tabindex')).toBeNull()
  })

  it('counts the workspaces of every repo a project header groups in Sleep All', async () => {
    const repos = ['clone-a', 'clone-b'].map((id): Repo => ({
      id,
      path: `/work/${id}`,
      displayName: id,
      badgeColor: '#6366f1',
      addedAt: 0,
      kind: 'git',
      upstream: { owner: 'acme', repo: 'widget' }
    }))
    const worktrees = repos.map((repo) =>
      makeWorktree({ id: `${repo.id}::/work/${repo.id}`, repoId: repo.id })
    )
    const projection = projectHostSetupProjectionFromRepos(repos)
    const headers = buildRows(
      'repo',
      worktrees,
      new Map(repos.map((repo) => [repo.id, repo])),
      null,
      new Set(),
      undefined,
      undefined,
      'manual',
      {},
      undefined,
      false,
      undefined,
      [],
      new Set(),
      new Map(),
      new Map(),
      [],
      {
        projects: projection.projects,
        projectHostSetups: projection.setups,
        groupingSettings: { mode: 'repository' }
      }
    ).filter((row) => row.type === 'header')
    expect(headers).toHaveLength(1)
    useAppStore.setState({
      worktreesByRepo: Object.fromEntries(
        worktrees.map((worktree) => [worktree.repoId, [worktree]])
      ),
      tabsByWorktree: Object.fromEntries(
        worktrees.map((worktree) => [worktree.id, [{ id: `tab-${worktree.repoId}` }]])
      ),
      ptyIdsByTabId: { 'tab-clone-a': ['pty-a'], 'tab-clone-b': ['pty-b'] }
    } as never)

    const { container, findByText } = renderHeader({ row: headers[0]! })
    fireEvent.contextMenu(container.querySelector('[data-repo-header-id]')!)

    expect(await findByText('Sleep All Workspaces (2)')).not.toBeNull()
  })

  it('leaves the copy on another host out of Sleep All on a host section header', async () => {
    const repo: Repo = {
      id: 'shared',
      path: '/work/shared',
      displayName: 'shared',
      badgeColor: '#6366f1',
      addedAt: 0,
      executionHostId: 'local'
    }
    const copy = { id: 'shared::/work/shared', repoId: 'shared' }
    useAppStore.setState({
      repos: [repo],
      worktreesByRepo: {
        shared: [
          makeWorktree({ ...copy, hostId: 'local' }),
          makeWorktree({ ...copy, hostId: 'ssh:box' })
        ]
      },
      tabsByWorktree: { [copy.id]: [{ id: 'tab' }] },
      ptyIdsByTabId: { tab: ['pty'] }
    } as never)

    const { container, findByText } = renderHeader({
      row: {
        type: 'header',
        key: 'repo:shared',
        label: 'shared',
        count: 1,
        icon: { kind: 'project' },
        repo,
        hostId: 'local'
      }
    })
    fireEvent.contextMenu(container.querySelector('[data-repo-header-id]')!)

    expect(await findByText('Sleep All Workspaces (1)')).not.toBeNull()
  })
})
