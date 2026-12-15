import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { NO_HIDDEN_PROJECTS } from '../../../../../../shared/project/catalog/hidden-projects'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { planSidebarRows } from '../../../../../../shared/sidebar-list/sidebar-row-plan'
import { indexSidebarFeed } from '../../../../../../shared/sidebar-list/feed/sidebar-feed-index'
import { planSidebarFeedRows } from '../../../../../../shared/sidebar-list/feed/plan-sidebar-feed-rows'
import { buildWorkspaceRows } from '../../../../../../shared/sidebar-list/feed-facts/workspace-rows'
import { EMPTY_SIDEBAR_FEED_DOMAINS } from '../../../../../../shared/sidebar-feed-client/sidebar-feed-snapshot'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../../../../shared/workspace-view/workspace-row-filters'
import { buildWindowOwnershipLookup } from '../../../../../../shared/window-ownership/window-ownership-lookup'
import { applySidebarWindowMarkers } from '../../../../../../shared/sidebar-list/windows/sidebar-window-markers'
import type { WorktreeGroupBy } from '../../../../../../shared/sidebar-list/row-types'
import { OTHER_WINDOWS_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
import { resolveWindowClaimMembershipRoots } from '../../../../../../shared/window-ownership/project-membership-roots'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowClaims,
  type WindowOwnershipSnapshot
} from '../../../../../../shared/window-ownership/window-claims'
import {
  desiredOwners,
  ownerByWorkspaceRecord,
  parentWindowKeyOfClaim
} from '../../../../../../shared/window-ownership/window-owner-resolution'
import type { WorktreeLineage } from '../../../../../../shared/worktree/lineage-types'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { getWorkspaceMarkerWindowKey } from '@/lib/workspace/ownership/window-ownership-index'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { computeVisibleWorktrees } from './compute-visible-worktrees'
import { createSleepingSweepHiddenCheck } from './sleeping-sweep-visibility'
import { buildVisibleWorktreeOptionsFromState } from './visible-worktree-options-from-state'

function makeRepo(id: string, displayName: string, hostId?: ExecutionHostId): Repo {
  return {
    id,
    path: `/repos/${displayName}`,
    displayName,
    badgeColor: '#3b82f6',
    addedAt: 1,
    ...(hostId && hostId !== LOCAL_EXECUTION_HOST_ID ? { connectionId: hostId } : {})
  }
}

function makeWorktree(
  id: string,
  repoId: string,
  opts: {
    hostId?: ExecutionHostId
    isMainWorktree?: boolean
    status?: string
    instanceId?: string
  } = {}
): Worktree {
  return {
    id,
    repoId,
    path: `/wt/${id}`,
    head: 'abc',
    branch: `refs/heads/${id}`,
    isBare: false,
    isMainWorktree: opts.isMainWorktree ?? false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedLinearIssue: null,
    linkedPR: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 100,
    ...(opts.hostId ? { hostId: opts.hostId } : {}),
    ...(opts.status ? { workspaceStatus: opts.status } : {}),
    ...(opts.instanceId ? { instanceId: opts.instanceId } : {})
  }
}

function buildOwnershipSnapshot(
  claims: readonly WindowClaims[],
  rows: readonly Worktree[],
  lineageById: Record<string, WorktreeLineage> = {}
): WindowOwnershipSnapshot {
  const normalizedRows: Worktree[] = rows.map((row) =>
    row.hostId ? row : { ...row, hostId: LOCAL_EXECUTION_HOST_ID }
  )
  const roots = resolveWindowClaimMembershipRoots({ rows: normalizedRows, lineageById }, claims)
  const desired = desiredOwners(claims, normalizedRows, roots)
  const annotatedClaims: WindowClaims[] = claims.map((entry) => {
    const primary = entry.claims[0]
    const parentWindowKey =
      primary && entry.parentWindowKey === undefined
        ? parentWindowKeyOfClaim(primary, claims, roots, entry.windowKey)
        : entry.parentWindowKey
    return parentWindowKey && parentWindowKey !== MAIN_WINDOW_KEY
      ? { ...entry, parentWindowKey }
      : entry
  })
  return {
    claims: annotatedClaims,
    ownerByWorkspace: ownerByWorkspaceRecord(desired)
  }
}

function makeTerminalTab(id: string, worktreeId: string): TerminalTab {
  return {
    id,
    ptyId: null,
    worktreeId,
    title: 'Terminal',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
}

function projectSidebar(args: {
  repos: Repo[]
  worktrees: Worktree[]
  ownership: WindowOwnershipSnapshot
  groupBy: WorktreeGroupBy
  showSleepingWorkspaces: boolean
  alwaysShowDefaultBranchWorkspace?: boolean
  tabsByWorktree?: Record<string, TerminalTab[]>
  ptyIdsByTabId?: Record<string, string[]>
  lineageById?: Record<string, WorktreeLineage>
  collapsedGroups?: Set<string>
  filterRepoIds?: string[]
  thisWindowKey?: string
}) {
  setWindowOwnershipSnapshot(args.ownership)
  const store = createTestStore()
  const worktreesByRepo: Record<string, Worktree[]> = {}
  for (const wt of args.worktrees) {
    ;(worktreesByRepo[wt.repoId] ??= []).push(wt)
  }
  store.setState({
    repos: args.repos,
    worktreesByRepo,
    showSleepingWorkspaces: args.showSleepingWorkspaces,
    alwaysShowDefaultBranchWorkspace: args.alwaysShowDefaultBranchWorkspace ?? true,
    // Topo hides the default-branch workspace by default; these cases are about popped-out rows.
    hideDefaultBranchWorkspace: false,
    filterRepoIds: args.filterRepoIds ?? [],
    worktreeLineageById: args.lineageById ?? {},
    tabsByWorktree: args.tabsByWorktree ?? {},
    ptyIdsByTabId: args.ptyIdsByTabId ?? {},
    browserTabsByWorktree: {},
    unifiedTabsByWorktree: {},
    groupBy: args.groupBy
  })
  const state = store.getState()
  const repoMap = new Map(args.repos.map((r) => [r.id, r]))
  const worktreeMap = new Map(args.worktrees.map((w) => [w.id, w]))
  const opts = buildVisibleWorktreeOptionsFromState(state, new Map(), repoMap)
  const visibleWorktrees = computeVisibleWorktrees(
    worktreesByRepo,
    args.worktrees.map((w) => w.id),
    opts
  )
  const plan = planSidebarRows({
    groupBy: args.groupBy,
    sortBy: 'manual',
    worktrees: visibleWorktrees,
    repoMap,
    repos: args.repos,
    prGroupOf: () => 'in-progress',
    workspaceStatuses: [
      { id: 'in-progress', label: 'In progress', color: '#3b82f6', icon: 'circle' },
      { id: 'in-review', label: 'In review', color: '#a855f7', icon: 'eye' }
    ],
    projectOrderBy: 'manual',
    lineageById: args.lineageById ?? {},
    worktreeMap,
    nestLineage: true,
    projectGroups: [],
    placeholderRepoIds: new Set(),
    importedWorktreesByRepo: new Map(),
    newExternalWorktreesInboxByRepo: new Map(),
    pendingCreations: [],
    folderWorkspaces: [],
    defaultHostId: LOCAL_EXECUTION_HOST_ID,
    pinnedDisplayPolicy: 'single-location',
    filterRepoIds: args.filterRepoIds ?? []
  })
  const rows = plan.render(args.collapsedGroups ?? new Set())
  const markedRows = applySidebarWindowMarkers({
    rows,
    visibleWorktrees,
    groupBy: args.groupBy,
    thisWindowKey: args.thisWindowKey ?? MAIN_WINDOW_KEY,
    ownership: args.ownership,
    repoMap,
    repos: args.repos,
    collapsedGroups: args.collapsedGroups,
    hasFilters: !args.showSleepingWorkspaces || (args.filterRepoIds?.length ?? 0) > 0
  })
  return { state, visibleWorktrees, rows, markedRows }
}

describe('popped-out workspace visibility and markers under hide-sleeping filter', () => {
  const repoA = makeRepo('repo-a', 'topo')
  const repoB = makeRepo('repo-b', 'acme-api')
  const mainA = makeWorktree('repo-a::main', 'repo-a', {
    isMainWorktree: true,
    status: 'in-progress'
  })
  const featA1 = makeWorktree('repo-a::feat-1', 'repo-a', {
    status: 'in-progress',
    instanceId: 'inst-a1'
  })
  const featA2 = makeWorktree('repo-a::feat-2', 'repo-a', {
    status: 'in-review',
    instanceId: 'inst-a2'
  })
  const featB1 = makeWorktree('repo-b::feat-1', 'repo-b', {
    status: 'in-progress',
    instanceId: 'inst-b1'
  })

  beforeEach(() => {
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  })

  afterEach(() => {
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  })

  it('keeps a single popped-out workspace visible as a marker across all groupBy modes when hide-sleeping is on', () => {
    // Main window evicted feat-1 tabs/PTYs when it moved to win-2; only feat-2 has a local live PTY.
    const worktrees = [mainA, featA1, featA2]
    const ownership = buildOwnershipSnapshot(
      [
        {
          windowKey: 'win-2',
          windowNumber: 2,
          claims: [
            { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'repo-a::feat-1' }
          ]
        }
      ],
      worktrees
    )

    for (const groupBy of ['repo', 'workspace-status', 'pr-status', 'none'] as const) {
      const { visibleWorktrees, markedRows, state } = projectSidebar({
        repos: [repoA],
        worktrees,
        ownership,
        groupBy,
        showSleepingWorkspaces: false,
        tabsByWorktree: { 'repo-a::feat-2': [makeTerminalTab('tab-2', 'repo-a::feat-2')] },
        ptyIdsByTabId: { 'tab-2': ['pty-2'] }
      })

      expect(
        visibleWorktrees.map((w) => w.id),
        `groupBy=${groupBy}`
      ).toEqual(['repo-a::main', 'repo-a::feat-1', 'repo-a::feat-2'])
      expect(
        markedRows.filter((r) => r.type === 'item').map((r) => r.worktree.id),
        `markedRows groupBy=${groupBy}`
      ).toContain('repo-a::feat-1')
      expect(getWorkspaceMarkerWindowKey('repo-a::feat-1', LOCAL_EXECUTION_HOST_ID)).toBe('win-2')
      expect(createSleepingSweepHiddenCheck(state)(featA1)).toBe(false)
    }
  })

  it('keeps every workspace in a multi-claim bulk pop-out window (#58614) visible when hide-sleeping is on', () => {
    const worktrees = [mainA, featA1, featA2, featB1]
    const ownership = buildOwnershipSnapshot(
      [
        {
          windowKey: 'win-multi',
          windowNumber: 2,
          claims: [
            { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'repo-a::feat-1' },
            { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'repo-b::feat-1' }
          ]
        }
      ],
      worktrees
    )

    const { visibleWorktrees, markedRows } = projectSidebar({
      repos: [repoA, repoB],
      worktrees,
      ownership,
      groupBy: 'repo',
      showSleepingWorkspaces: false,
      // Neither popped-out workspace has tabs in main; feat-2 is genuinely sleeping in main.
      tabsByWorktree: {},
      ptyIdsByTabId: {}
    })

    expect(visibleWorktrees.map((w) => w.id)).toEqual([
      'repo-a::main',
      'repo-a::feat-1',
      'repo-b::feat-1'
    ])
    expect(markedRows.filter((r) => r.type === 'item').map((r) => r.worktree.id)).toEqual([
      'repo-a::main',
      'repo-a::feat-1',
      'repo-b::feat-1'
    ])
  })

  it('keeps child workspaces visible when either child or parent is popped out under hide-sleeping', () => {
    const parent = featA1
    const child = makeWorktree('repo-a::child-1', 'repo-a', {
      status: 'in-progress',
      instanceId: 'inst-child'
    })
    const lineageById: Record<string, WorktreeLineage> = {
      'repo-a::child-1': {
        worktreeId: 'repo-a::child-1',
        worktreeInstanceId: 'inst-child',
        parentWorktreeId: 'repo-a::feat-1',
        parentWorktreeInstanceId: 'inst-a1',
        origin: 'orchestration',
        capture: { source: 'explicit-cli-flag', confidence: 'explicit' },
        createdAt: 1
      }
    }
    const worktrees = [mainA, parent, child]

    // Case A: child popped out, parent sleeping in main -> child stays visible AND injects sleeping parent ancestor.
    const childOwnership = buildOwnershipSnapshot(
      [
        {
          windowKey: 'win-child',
          windowNumber: 2,
          claims: [
            { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'repo-a::child-1' }
          ]
        }
      ],
      worktrees,
      lineageById
    )
    const childResult = projectSidebar({
      repos: [repoA],
      worktrees,
      ownership: childOwnership,
      groupBy: 'repo',
      showSleepingWorkspaces: false,
      lineageById
    })
    expect(childResult.visibleWorktrees.map((w) => w.id)).toEqual([
      'repo-a::main',
      'repo-a::feat-1',
      'repo-a::child-1'
    ])

    // Case B: parent popped out -> child moves with parent to win-parent -> both evicted from main, both stay visible.
    const parentOwnership = buildOwnershipSnapshot(
      [
        {
          windowKey: 'win-parent',
          windowNumber: 2,
          claims: [
            { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'repo-a::feat-1' }
          ]
        }
      ],
      worktrees,
      lineageById
    )
    expect(
      parentOwnership.ownerByWorkspace[
        workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo-a::child-1')
      ]
    ).toBe('win-parent')
    const parentResult = projectSidebar({
      repos: [repoA],
      worktrees,
      ownership: parentOwnership,
      groupBy: 'repo',
      showSleepingWorkspaces: false,
      lineageById
    })
    expect(parentResult.visibleWorktrees.map((w) => w.id)).toEqual([
      'repo-a::main',
      'repo-a::feat-1',
      'repo-a::child-1'
    ])
  })

  it('keeps a popped-out project marker and collapsed project counts intact under hide-sleeping', () => {
    const worktrees = [mainA, featB1]
    const projectOwnership = buildOwnershipSnapshot(
      [
        {
          windowKey: 'win-proj-b',
          windowNumber: 2,
          claims: [{ kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo-b' }]
        }
      ],
      worktrees
    )

    // Popped-out project with only a non-main worktree (evicted from main) must not drop its ProjectWindowMarkerRow.
    for (const groupBy of ['repo', 'workspace-status', 'none'] as const) {
      const { markedRows } = projectSidebar({
        repos: [repoA, repoB],
        worktrees,
        ownership: projectOwnership,
        groupBy,
        showSleepingWorkspaces: false,
        collapsedGroups: groupBy === 'repo' ? new Set(['repo:repo-b']) : new Set()
      })
      const projectMarker = markedRows.find((r) => r.type === 'project-window-marker')
      expect(projectMarker?.type, `groupBy=${groupBy}`).toBe('project-window-marker')
      if (projectMarker?.type === 'project-window-marker') {
        expect(projectMarker.windowKey).toBe('win-proj-b')
        expect(projectMarker.worktreeRefs.map((ref) => ref.worktreeId)).toEqual(['repo-b::feat-1'])
      }
      if (groupBy !== 'repo') {
        expect(
          markedRows.some((r) => r.type === 'header' && r.key === OTHER_WINDOWS_GROUP_KEY)
        ).toBe(true)
      }
    }

    // Collapsed project containing a popped-out workspace keeps count = 1 when hide-sleeping is on.
    const wsOwnership = buildOwnershipSnapshot(
      [
        {
          windowKey: 'win-b1',
          windowNumber: 2,
          claims: [
            { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'repo-b::feat-1' }
          ]
        }
      ],
      worktrees
    )
    const collapsedResult = projectSidebar({
      repos: [repoA, repoB],
      worktrees,
      ownership: wsOwnership,
      groupBy: 'repo',
      showSleepingWorkspaces: false,
      collapsedGroups: new Set(['repo:repo-b'])
    })
    const repoBHeader = collapsedResult.markedRows.find(
      (r) => r.type === 'header' && r.repo?.id === 'repo-b'
    )
    expect(repoBHeader?.type === 'header' ? repoBHeader.count : -1).toBe(1)
  })

  it('still respects explicit repo filters (W23) and hides returned idle workspaces when hide-sleeping is on', () => {
    const worktrees = [mainA, featA1, featB1]
    const ownership = buildOwnershipSnapshot(
      [
        {
          windowKey: 'win-b1',
          windowNumber: 2,
          claims: [
            { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'repo-b::feat-1' }
          ]
        }
      ],
      worktrees
    )

    // Explicit repo filter to repo-a still hides repo-b's popped-out workspace.
    const filtered = projectSidebar({
      repos: [repoA, repoB],
      worktrees,
      ownership,
      groupBy: 'repo',
      showSleepingWorkspaces: false,
      filterRepoIds: ['repo-a']
    })
    expect(filtered.visibleWorktrees.map((w) => w.id)).toEqual(['repo-a::main'])

    // Once returned to main with no live tabs, hide-sleeping hides the genuinely idle workspace again.
    const returned = projectSidebar({
      repos: [repoA, repoB],
      worktrees,
      ownership: { claims: [], ownerByWorkspace: {} },
      groupBy: 'repo',
      showSleepingWorkspaces: false
    })
    expect(returned.visibleWorktrees.map((w) => w.id)).toEqual(['repo-a::main'])
  })

  it('keeps a nested workspace marker visible inside a project window and in the main-feed projection under hide-sleeping', () => {
    const worktrees = [mainA, featA1, featA2]
    const ownership = buildOwnershipSnapshot(
      [
        {
          windowKey: 'win-proj-a',
          windowNumber: 2,
          claims: [{ kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo-a' }]
        },
        {
          windowKey: 'win-nested-a1',
          windowNumber: 3,
          claims: [
            { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'repo-a::feat-1' }
          ]
        }
      ],
      worktrees
    )
    const lookup = buildWindowOwnershipLookup(ownership)
    const repoMap = new Map([[repoA.id, repoA]])

    // Project window sidebar (thisWindowKey = win-proj-a): feat-1 belongs to win-nested-a1, feat-2 is idle in win-proj-a.
    const nestedVisible = computeVisibleWorktrees(
      { 'repo-a': worktrees },
      worktrees.map((w) => w.id),
      {
        filterRepoIds: [],
        showSleepingWorkspaces: false,
        tabsByWorktree: {},
        ptyIdsByTabId: {},
        worktreeIdsWithLiveAgent: new Set(),
        hideDefaultBranchWorkspace: false,
        hideAutomationGeneratedWorkspaces: false,
        hideCliCreatedWorkspaces: false,
        hideDetachedHeadWorkspaces: false,
        hideWorkspacesFromOtherDevices: false,
        pairedDeviceIdsByEnvironment: new Map(),
        alwaysShowDefaultBranchWorkspace: true,
        repoMap,
        hiddenProjects: NO_HIDDEN_PROJECTS,
        workspaceHostScope: 'all',
        defaultHostId: LOCAL_EXECUTION_HOST_ID,
        worktreeLineageById: {},
        windowOwnership: lookup,
        thisWindowKey: 'win-proj-a'
      }
    )
    expect(nestedVisible.map((w) => w.id)).toEqual(['repo-a::main', 'repo-a::feat-1'])

    // Main-sidebar-feed projection (planSidebarFeedRows): idle popped-out workspace stays visible in main under hide-sleeping.
    const domains = {
      ...EMPTY_SIDEBAR_FEED_DOMAINS,
      workspaces: buildWorkspaceRows({
        worktrees,
        folderWorkspaces: [],
        repos: [repoA],
        lineageById: {}
      })
    }
    const index = indexSidebarFeed(domains, [repoA])
    const planned = planSidebarFeedRows(
      domains,
      index,
      {
        repos: [repoA],
        projectGroups: [],
        projectGrouping: { projects: [], projectHostSetups: [] }
      },
      {
        groupBy: 'repo',
        sortBy: 'manual',
        projectOrderBy: 'manual',
        collapsedGroups: new Set(),
        filters: { ...NO_WORKSPACE_ROW_FILTERS, hideSleepingWorkspaces: true },
        workspaceHostScope: 'all',
        visibleWorkspaceHostIds: null,
        workspaceStatuses: [],
        pinnedDisplayPolicy: 'single-location',
        defaultHostId: LOCAL_EXECUTION_HOST_ID,
        hostLabelOverrides: new Map(),
        localHostLabel: 'Local Mac'
      },
      worktrees.map((w) => `${LOCAL_EXECUTION_HOST_ID}|${w.id}`),
      { windowOwnership: lookup, thisWindowKey: MAIN_WINDOW_KEY }
    )
    expect(planned.visibleWorktrees.map((w) => w.id)).toEqual([
      'repo-a::main',
      'repo-a::feat-1',
      'repo-a::feat-2'
    ])
  })
})
