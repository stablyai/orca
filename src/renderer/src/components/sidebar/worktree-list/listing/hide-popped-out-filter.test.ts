import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { NO_HIDDEN_PROJECTS } from '../../../../../../shared/project/catalog/hidden-projects'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { EMPTY_SIDEBAR_FEED_DOMAINS } from '../../../../../../shared/sidebar-feed-client/sidebar-feed-snapshot'
import { buildWorkspaceRows } from '../../../../../../shared/sidebar-list/feed-facts/workspace-rows'
import {
  planSidebarFeedRows,
  type SidebarFeedView
} from '../../../../../../shared/sidebar-list/feed/plan-sidebar-feed-rows'
import { indexSidebarFeed } from '../../../../../../shared/sidebar-list/feed/sidebar-feed-index'
import { OTHER_WINDOWS_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
import { planSidebarRows } from '../../../../../../shared/sidebar-list/sidebar-row-plan'
import { applySidebarWindowMarkers } from '../../../../../../shared/sidebar-list/windows/sidebar-window-markers'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowOwnershipSnapshot
} from '../../../../../../shared/window-ownership/window-claims'
import { buildWindowOwnershipLookup } from '../../../../../../shared/window-ownership/window-ownership-lookup'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../../../../shared/workspace-view/workspace-row-filters'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { computeVisibleWorktrees } from './compute-visible-worktrees'
import { buildVisibleWorktreeOptionsFromState } from './visible-worktree-options-from-state'
import {
  buildShortcutTargetsFromRenderedRows,
  computeUnmountedSidebarRows
} from './visible-worktrees'

const REMOTE_HOST_ID: ExecutionHostId = 'ssh:remote-1'

function makeRepo(id: string, displayName: string, sshConnectionId?: string): Repo {
  return {
    id,
    path: `/repos/${displayName}`,
    displayName,
    badgeColor: '#3b82f6',
    addedAt: 1,
    ...(sshConnectionId ? { connectionId: sshConnectionId } : {})
  }
}

function makeWorktree(
  id: string,
  repoId: string,
  opts: { hostId?: ExecutionHostId; isMainWorktree?: boolean; isUnread?: boolean } = {}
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
    isUnread: opts.isUnread ?? false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 100,
    ...(opts.hostId ? { hostId: opts.hostId } : {})
  }
}

function makeProjectGroup(id: string, name: string, tabOrder = 0): ProjectGroup {
  return {
    id,
    name,
    parentPath: null,
    parentGroupId: null,
    createdFrom: 'manual',
    tabOrder,
    isCollapsed: false,
    color: null,
    createdAt: 1,
    updatedAt: 1
  }
}

function makeFolderWorkspace(
  id: string,
  name: string,
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): FolderWorkspace {
  return {
    id,
    name,
    folderPath: `/folders/${name}`,
    projectGroupId: 'group-1',
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 100,
    createdAt: 1,
    updatedAt: 1,
    executionHostId: hostId
  }
}

describe('Hide popped-out workspaces filter', () => {
  const repoA = makeRepo('repo-a', 'alpha')
  const repoB = makeRepo('repo-b', 'beta')
  const repoRemote = makeRepo('repo-r', 'gamma', 'remote-1')
  const repos = [repoA, repoB, repoRemote]
  const repoMap = new Map(repos.map((r) => [r.id, r]))

  const wtMain = makeWorktree('repo-a::main', 'repo-a', { isMainWorktree: true })
  const wtPopped = makeWorktree('repo-a::feat-1', 'repo-a', { isUnread: true })
  const wtProjPopped = makeWorktree('repo-b::main', 'repo-b', { isMainWorktree: true })
  const wtRemotePopped = makeWorktree('repo-r::feat-r', 'repo-r', { hostId: REMOTE_HOST_ID })
  const worktrees = [wtMain, wtPopped, wtProjPopped, wtRemotePopped]

  const folderMain = makeFolderWorkspace('folder-main', 'Notes')
  const folderPopped = makeFolderWorkspace('folder-popped', 'Scratch')
  const folderWorkspaces = [folderMain, folderPopped]

  const snapshot: WindowOwnershipSnapshot = {
    claims: [
      {
        windowKey: 'win-ws',
        windowNumber: 2,
        claims: [
          { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: wtPopped.id },
          {
            kind: 'workspace',
            hostId: LOCAL_EXECUTION_HOST_ID,
            workspaceKey: folderWorkspaceKey(folderPopped.id)
          },
          { kind: 'workspace', hostId: REMOTE_HOST_ID, workspaceKey: wtRemotePopped.id }
        ]
      },
      {
        windowKey: 'win-proj',
        windowNumber: 3,
        claims: [{ kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: repoB.id }]
      }
    ],
    ownerByWorkspace: {
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wtPopped.id)]: 'win-ws',
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, folderWorkspaceKey(folderPopped.id))]: 'win-ws',
      [workspaceIdentityOf(REMOTE_HOST_ID, wtRemotePopped.id)]: 'win-ws',
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wtProjPopped.id)]: 'win-proj'
    }
  }
  const lookup = buildWindowOwnershipLookup(snapshot)

  it('keeps popped-out rows when off and hides popped-out worktrees, remote worktrees, and folder workspaces when on (with no attention exception)', () => {
    const domains = {
      ...EMPTY_SIDEBAR_FEED_DOMAINS,
      workspaces: buildWorkspaceRows({
        worktrees,
        folderWorkspaces,
        repos,
        lineageById: {}
      })
    }
    const index = indexSidebarFeed(domains, repos)
    const rankedIdentities = worktrees.map(getWorktreeHostIdentity)
    const view: SidebarFeedView = {
      groupBy: 'repo',
      sortBy: 'manual',
      projectOrderBy: 'manual',
      collapsedGroups: new Set<string>(),
      filters: NO_WORKSPACE_ROW_FILTERS,
      workspaceHostScope: 'all',
      visibleWorkspaceHostIds: null,
      workspaceStatuses: [],
      pinnedDisplayPolicy: 'single-location',
      defaultHostId: LOCAL_EXECUTION_HOST_ID,
      hostLabelOverrides: new Map<ExecutionHostId, string>(),
      localHostLabel: 'Local Mac'
    }
    const catalog = {
      repos,
      projectGroups: [],
      projectGrouping: { projects: [], projectHostSetups: [] }
    }

    const offPlan = planSidebarFeedRows(domains, index, catalog, view, rankedIdentities, {
      windowOwnership: lookup,
      thisWindowKey: MAIN_WINDOW_KEY,
      hidePoppedOutWorkspaces: false
    })
    expect(offPlan.visibleWorktrees.map((w) => w.id)).toEqual(worktrees.map((w) => w.id))
    expect(offPlan.visibleFolderWorkspaces.map((f) => f.id)).toEqual([
      'folder-main',
      'folder-popped'
    ])

    const onPlan = planSidebarFeedRows(domains, index, catalog, view, rankedIdentities, {
      windowOwnership: lookup,
      thisWindowKey: MAIN_WINDOW_KEY,
      hidePoppedOutWorkspaces: true
    })
    expect(onPlan.visibleWorktrees.map((w) => w.id)).toEqual(['repo-a::main'])
    expect(onPlan.visibleFolderWorkspaces.map((f) => f.id)).toEqual(['folder-main'])

    // Window-list model (computeVisibleWorktrees) matches, even when popped-out worktree has a live agent.
    const visibleWindowList = computeVisibleWorktrees(
      {
        'repo-a': [wtMain, wtPopped],
        'repo-b': [wtProjPopped],
        'repo-r': [wtRemotePopped]
      },
      worktrees.map((w) => w.id),
      {
        filterRepoIds: [],
        showSleepingWorkspaces: true,
        tabsByWorktree: null,
        ptyIdsByTabId: null,
        worktreeIdsWithLiveAgent: new Set([wtPopped.id]),
        hideDefaultBranchWorkspace: false,
        hideAutomationGeneratedWorkspaces: false,
        hideCliCreatedWorkspaces: false,
        hideDetachedHeadWorkspaces: false,
        hideWorkspacesFromOtherDevices: false,
        hidePoppedOutWorkspaces: true,
        pairedDeviceIdsByEnvironment: new Map(),
        alwaysShowDefaultBranchWorkspace: true,
        repoMap,
        hiddenProjects: NO_HIDDEN_PROJECTS,
        workspaceHostScope: 'all',
        defaultHostId: LOCAL_EXECUTION_HOST_ID,
        worktreeLineageById: {},
        windowOwnership: lookup,
        thisWindowKey: MAIN_WINDOW_KEY
      }
    )
    expect(visibleWindowList.map((w) => w.id)).toEqual(['repo-a::main'])
  })

  it('omits popped-out project markers in repo mode and "In other windows" in flat mode when hidePoppedOut is true', () => {
    const repoPlan = planSidebarRows({
      groupBy: 'repo',
      sortBy: 'manual',
      worktrees: [wtMain, wtProjPopped],
      repoMap,
      repos: [repoA, repoB],
      prGroupOf: () => 'in-progress',
      repoOrder: new Map([
        ['repo-a', 0],
        ['repo-b', 1]
      ]),
      workspaceStatuses: [],
      projectOrderBy: 'manual',
      lineageById: {},
      worktreeMap: new Map([
        [wtMain.id, wtMain],
        [wtProjPopped.id, wtProjPopped]
      ]),
      nestLineage: false,
      projectGroups: [],
      placeholderRepoIds: new Set(['repo-b']),
      importedWorktreesByRepo: new Map(),
      newExternalWorktreesInboxByRepo: new Map(),
      pendingCreations: [],
      projectGrouping: { projects: [], projectHostSetups: [] },
      folderWorkspaces: [],
      hostLabelById: new Map(),
      defaultHostId: LOCAL_EXECUTION_HOST_ID,
      pinnedDisplayPolicy: 'single-location',
      filterRepoIds: [],
      hiddenProjects: NO_HIDDEN_PROJECTS
    })
    const repoRows = repoPlan.render(new Set())

    const shownMarkers = applySidebarWindowMarkers({
      rows: repoRows,
      visibleWorktrees: [wtMain, wtProjPopped],
      groupBy: 'repo',
      thisWindowKey: MAIN_WINDOW_KEY,
      ownership: lookup,
      repoMap,
      repos: [repoA, repoB],
      hidePoppedOut: false
    })
    expect(shownMarkers.some((r) => r.type === 'project-window-marker')).toBe(true)

    const hiddenMarkersRepo = applySidebarWindowMarkers({
      rows: repoRows,
      visibleWorktrees: [wtMain],
      groupBy: 'repo',
      thisWindowKey: MAIN_WINDOW_KEY,
      ownership: lookup,
      repoMap,
      repos: [repoA, repoB],
      hasFilters: true,
      hidePoppedOut: true
    })
    expect(hiddenMarkersRepo.some((r) => r.type === 'project-window-marker')).toBe(false)
    expect(hiddenMarkersRepo.filter((r) => r.type === 'item').map((r) => r.worktree.id)).toEqual([
      'repo-a::main'
    ])

    const flatPlan = planSidebarRows({
      groupBy: 'none',
      sortBy: 'manual',
      worktrees: [wtMain, wtProjPopped],
      repoMap,
      repos: [repoA, repoB],
      prGroupOf: () => 'in-progress',
      repoOrder: new Map(),
      workspaceStatuses: [],
      projectOrderBy: 'manual',
      lineageById: {},
      worktreeMap: new Map([
        [wtMain.id, wtMain],
        [wtProjPopped.id, wtProjPopped]
      ]),
      nestLineage: false,
      projectGroups: [],
      placeholderRepoIds: new Set(),
      importedWorktreesByRepo: new Map(),
      newExternalWorktreesInboxByRepo: new Map(),
      pendingCreations: [],
      projectGrouping: { projects: [], projectHostSetups: [] },
      folderWorkspaces: [],
      hostLabelById: new Map(),
      defaultHostId: LOCAL_EXECUTION_HOST_ID,
      pinnedDisplayPolicy: 'single-location',
      filterRepoIds: [],
      hiddenProjects: NO_HIDDEN_PROJECTS
    })
    const flatRows = flatPlan.render(new Set())

    const shownFlat = applySidebarWindowMarkers({
      rows: flatRows,
      visibleWorktrees: [wtMain, wtProjPopped],
      groupBy: 'none',
      thisWindowKey: MAIN_WINDOW_KEY,
      ownership: lookup,
      repoMap,
      repos: [repoA, repoB],
      hidePoppedOut: false
    })
    expect(shownFlat.some((r) => r.type === 'header' && r.key === OTHER_WINDOWS_GROUP_KEY)).toBe(
      true
    )

    const hiddenFlat = applySidebarWindowMarkers({
      rows: flatRows,
      visibleWorktrees: [wtMain],
      groupBy: 'none',
      thisWindowKey: MAIN_WINDOW_KEY,
      ownership: lookup,
      repoMap,
      repos: [repoA, repoB],
      hasFilters: true,
      hidePoppedOut: true
    })
    expect(hiddenFlat.some((r) => r.type === 'header' && r.key === OTHER_WINDOWS_GROUP_KEY)).toBe(
      false
    )
    expect(hiddenFlat.some((r) => r.type === 'project-window-marker')).toBe(false)
  })

  it('does not filter rows inside a scoped popped-out window even when hidePoppedOutWorkspaces is true', () => {
    const domains = {
      ...EMPTY_SIDEBAR_FEED_DOMAINS,
      workspaces: buildWorkspaceRows({
        worktrees: [wtMain, wtProjPopped],
        folderWorkspaces: [],
        repos: [repoA, repoB],
        lineageById: {}
      })
    }
    const index = indexSidebarFeed(domains, [repoA, repoB])
    const planned = planSidebarFeedRows(
      domains,
      index,
      {
        repos: [repoA, repoB],
        projectGroups: [],
        projectGrouping: { projects: [], projectHostSetups: [] }
      },
      {
        groupBy: 'repo',
        sortBy: 'manual',
        projectOrderBy: 'manual',
        collapsedGroups: new Set(),
        filters: NO_WORKSPACE_ROW_FILTERS,
        workspaceHostScope: 'all',
        visibleWorkspaceHostIds: null,
        workspaceStatuses: [],
        pinnedDisplayPolicy: 'single-location',
        defaultHostId: LOCAL_EXECUTION_HOST_ID,
        hostLabelOverrides: new Map(),
        localHostLabel: 'Local Mac'
      },
      [`${LOCAL_EXECUTION_HOST_ID}|${wtMain.id}`, `${LOCAL_EXECUTION_HOST_ID}|${wtProjPopped.id}`],
      {
        projectWindowScope: {
          kind: 'tab',
          windowKey: 'win-tab',
          hostId: LOCAL_EXECUTION_HOST_ID,
          workspaceKey: wtMain.id,
          repoId: repoA.id,
          snapshot
        },
        windowOwnership: lookup,
        thisWindowKey: 'win-tab',
        hidePoppedOutWorkspaces: true
      }
    )
    expect(planned.visibleWorktrees.map((w) => w.id)).toEqual(['repo-a::main'])
  })

  it('M1: gates shortcut and unmounted main-order visibility on effective window key in workspace/tab windows', () => {
    const prevWindow = globalThis.window
    const prevState = useAppStore.getState()
    const wtMain2 = makeWorktree('repo-a::feat-2', 'repo-a')
    const localRepos = [repoA, repoB]
    const localRepoMap = new Map(localRepos.map((r) => [r.id, r]))
    const localWorktreesByRepo = {
      'repo-a': [wtMain, wtPopped, wtMain2],
      'repo-b': [wtProjPopped]
    }
    const sortedIds = [wtMain.id, wtPopped.id, wtMain2.id, wtProjPopped.id]

    const setWindowOwnership = (windowKey: string, windowKind: string): void => {
      Object.defineProperty(globalThis, 'window', {
        value: { api: { ownership: { windowKey, windowKind } } },
        configurable: true,
        writable: true
      })
    }

    try {
      setWindowOwnershipSnapshot(snapshot)
      const pgFolders = makeProjectGroup('group-1', 'Folders', 0)
      useAppStore.setState({
        repos: localRepos,
        worktreesByRepo: localWorktreesByRepo,
        projectGroups: [pgFolders],
        folderWorkspaces: [folderMain, folderPopped],
        groupBy: 'repo',
        sortBy: 'name',
        filterRepoIds: [],
        showSleepingWorkspaces: true,
        hidePoppedOutWorkspaces: true,
        collapsedGroups: new Set()
      })

      setWindowOwnership(MAIN_WINDOW_KEY, 'main')
      const mainOptions = buildVisibleWorktreeOptionsFromState(
        useAppStore.getState(),
        new Map(),
        localRepoMap
      )
      expect(mainOptions.thisWindowKey).toBe(MAIN_WINDOW_KEY)
      expect(mainOptions.hidePoppedOutWorkspaces).toBe(true)
      const mainVisible = computeVisibleWorktrees(localWorktreesByRepo, sortedIds, mainOptions).map(
        (w) => w.id
      )
      expect(mainVisible).toEqual(['repo-a::main', 'repo-a::feat-2'])

      // Cmd+N shortcut targets in main drop popped-out worktrees, folder workspaces, and project markers.
      const mainRows = computeUnmountedSidebarRows()
      expect(mainRows.some((r) => r.type === 'project-window-marker')).toBe(false)
      expect(
        buildShortcutTargetsFromRenderedRows(mainRows, 'single-location').map((t) => t.id)
      ).toEqual([folderWorkspaceKey(folderMain.id), 'repo-a::main', 'repo-a::feat-2'])

      // Workspace and tab windows share main's effectiveWindowKey for buildVisibleWorktreeOptionsFromState
      // so main-order filtering agrees with main instead of leaving popped-out rows in Cmd+N numbering.
      for (const windowKind of ['workspace', 'tab'] as const) {
        setWindowOwnership('win-ws', windowKind)
        const secondaryOptions = buildVisibleWorktreeOptionsFromState(
          useAppStore.getState(),
          new Map(),
          localRepoMap
        )
        expect(secondaryOptions.thisWindowKey, windowKind).toBe(MAIN_WINDOW_KEY)
        expect(secondaryOptions.hidePoppedOutWorkspaces, windowKind).toBe(true)
        expect(
          computeVisibleWorktrees(localWorktreesByRepo, sortedIds, secondaryOptions).map(
            (w) => w.id
          ),
          windowKind
        ).toEqual(mainVisible)
      }

      // Scoped workspace window keeps its own claimed workspaces (folder + worktree) in computeUnmountedSidebarRows despite main's filter.
      setWindowOwnership('win-ws', 'workspace')
      expect(
        buildShortcutTargetsFromRenderedRows(computeUnmountedSidebarRows(), 'single-location').map(
          (t) => t.id
        )
      ).toEqual([folderWorkspaceKey(folderPopped.id), wtPopped.id])
    } finally {
      setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
      Object.defineProperty(globalThis, 'window', {
        value: prevWindow,
        configurable: true,
        writable: true
      })
      useAppStore.setState({
        repos: prevState.repos,
        worktreesByRepo: prevState.worktreesByRepo,
        projectGroups: prevState.projectGroups,
        folderWorkspaces: prevState.folderWorkspaces,
        groupBy: prevState.groupBy,
        sortBy: prevState.sortBy,
        filterRepoIds: prevState.filterRepoIds,
        showSleepingWorkspaces: prevState.showSleepingWorkspaces,
        hidePoppedOutWorkspaces: prevState.hidePoppedOutWorkspaces,
        collapsedGroups: prevState.collapsedGroups
      })
    }
  })

  it('hides project-group headers whose only members are popped out (expanded or collapsed) while keeping collapsed groups with main-owned projects', () => {
    const pgPopped = makeProjectGroup('pg-popped', 'Popped Group', 0)
    const pgKeep = makeProjectGroup('pg-keep', 'Keep Group', 1)
    const pgMixed = makeProjectGroup('pg-mixed', 'Mixed Group', 2)
    const pgFoldersOnly = makeProjectGroup('pg-folders', 'Popped Folders', 3)

    const repoInKeep = { ...makeRepo('repo-keep', 'keep'), projectGroupId: pgKeep.id }
    const repoInPopped = { ...makeRepo('repo-popped', 'popped'), projectGroupId: pgPopped.id }
    const repoMixedMain = { ...makeRepo('repo-mix-a', 'mix-a'), projectGroupId: pgMixed.id }
    const repoMixedPopped = { ...makeRepo('repo-mix-b', 'mix-b'), projectGroupId: pgMixed.id }
    const groupedRepos = [repoInKeep, repoInPopped, repoMixedMain, repoMixedPopped]
    const groupedRepoMap = new Map(groupedRepos.map((r) => [r.id, r]))

    const wtKeep = makeWorktree('repo-keep::main', repoInKeep.id, { isMainWorktree: true })
    const wtPoppedProj = makeWorktree('repo-popped::main', repoInPopped.id, {
      isMainWorktree: true
    })
    const wtMixMain = makeWorktree('repo-mix-a::main', repoMixedMain.id, { isMainWorktree: true })
    const wtMixPopped = makeWorktree('repo-mix-b::main', repoMixedPopped.id, {
      isMainWorktree: true
    })
    const groupedWorktrees = [wtKeep, wtPoppedProj, wtMixMain, wtMixPopped]

    const poppedOnlyFolder: FolderWorkspace = {
      ...makeFolderWorkspace('folder-only-popped', 'Popped Folder'),
      projectGroupId: pgFoldersOnly.id
    }

    const groupedSnapshot: WindowOwnershipSnapshot = {
      claims: [
        {
          windowKey: 'win-proj-popped',
          windowNumber: 2,
          claims: [{ kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: repoInPopped.id }]
        },
        {
          windowKey: 'win-proj-mix-b',
          windowNumber: 3,
          claims: [{ kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: repoMixedPopped.id }]
        },
        {
          windowKey: 'win-folder',
          windowNumber: 4,
          claims: [
            {
              kind: 'workspace',
              hostId: LOCAL_EXECUTION_HOST_ID,
              workspaceKey: folderWorkspaceKey(poppedOnlyFolder.id)
            }
          ]
        }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wtPoppedProj.id)]: 'win-proj-popped',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wtMixPopped.id)]: 'win-proj-mix-b',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, folderWorkspaceKey(poppedOnlyFolder.id))]:
          'win-folder'
      }
    }
    const groupedLookup = buildWindowOwnershipLookup(groupedSnapshot)

    const domains = {
      ...EMPTY_SIDEBAR_FEED_DOMAINS,
      workspaces: buildWorkspaceRows({
        worktrees: groupedWorktrees,
        folderWorkspaces: [poppedOnlyFolder],
        repos: groupedRepos,
        lineageById: {}
      })
    }
    const index = indexSidebarFeed(domains, groupedRepos)
    const rankedIdentities = groupedWorktrees.map(getWorktreeHostIdentity)
    const catalog = {
      repos: groupedRepos,
      projectGroups: [pgPopped, pgKeep, pgMixed, pgFoldersOnly],
      projectGrouping: { projects: [], projectHostSetups: [] }
    }
    const view: SidebarFeedView = {
      groupBy: 'repo',
      sortBy: 'manual',
      projectOrderBy: 'manual',
      collapsedGroups: new Set<string>(),
      filters: NO_WORKSPACE_ROW_FILTERS,
      workspaceHostScope: 'all',
      visibleWorkspaceHostIds: null,
      workspaceStatuses: [],
      pinnedDisplayPolicy: 'single-location',
      defaultHostId: LOCAL_EXECUTION_HOST_ID,
      hostLabelOverrides: new Map<ExecutionHostId, string>(),
      localHostLabel: 'Local Mac'
    }

    const planned = planSidebarFeedRows(domains, index, catalog, view, rankedIdentities, {
      windowOwnership: groupedLookup,
      thisWindowKey: MAIN_WINDOW_KEY,
      hidePoppedOutWorkspaces: true
    })

    // Expanded: Popped Group and Popped Folders hide; Keep Group and Mixed Group (count 1) remain.
    const expandedMarked = applySidebarWindowMarkers({
      rows: planned.plan.render(new Set()),
      visibleWorktrees: planned.visibleWorktrees,
      groupBy: 'repo',
      thisWindowKey: MAIN_WINDOW_KEY,
      ownership: groupedLookup,
      repoMap: groupedRepoMap,
      repos: groupedRepos,
      collapsedGroups: new Set(),
      hasFilters: true,
      hidePoppedOut: true
    })
    const expandedGroupHeaders = expandedMarked.filter(
      (r) => r.type === 'header' && r.projectGroup !== undefined && r.repo === undefined
    )
    expect(expandedGroupHeaders.map((r) => (r.type === 'header' ? [r.key, r.count] : []))).toEqual([
      ['project-group:pg-keep', 1],
      ['project-group:pg-mixed', 1]
    ])

    // Collapsed: Keep Group and Mixed Group (count 1) stay visible; Popped Group and Popped Folders hide.
    const collapsedGroups = new Set([
      'project-group:pg-popped',
      'project-group:pg-keep',
      'project-group:pg-mixed',
      'project-group:pg-folders'
    ])
    const collapsedMarked = applySidebarWindowMarkers({
      rows: planned.plan.render(collapsedGroups),
      visibleWorktrees: planned.visibleWorktrees,
      groupBy: 'repo',
      thisWindowKey: MAIN_WINDOW_KEY,
      ownership: groupedLookup,
      repoMap: groupedRepoMap,
      repos: groupedRepos,
      collapsedGroups,
      hasFilters: true,
      hidePoppedOut: true
    })
    const collapsedGroupHeaders = collapsedMarked.filter(
      (r) => r.type === 'header' && r.projectGroup !== undefined && r.repo === undefined
    )
    expect(collapsedGroupHeaders.map((r) => (r.type === 'header' ? [r.key, r.count] : []))).toEqual(
      [
        ['project-group:pg-keep', 1],
        ['project-group:pg-mixed', 1]
      ]
    )

    // Folder-only pop-out with NO project windows open still hides the emptied project group.
    const folderOnlySnapshot: WindowOwnershipSnapshot = {
      claims: [
        {
          windowKey: 'win-folder',
          windowNumber: 2,
          claims: [
            {
              kind: 'workspace',
              hostId: LOCAL_EXECUTION_HOST_ID,
              workspaceKey: folderWorkspaceKey(poppedOnlyFolder.id)
            }
          ]
        }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, folderWorkspaceKey(poppedOnlyFolder.id))]:
          'win-folder'
      }
    }
    const folderOnlyLookup = buildWindowOwnershipLookup(folderOnlySnapshot)
    const folderOnlyPlan = planSidebarFeedRows(domains, index, catalog, view, rankedIdentities, {
      windowOwnership: folderOnlyLookup,
      thisWindowKey: MAIN_WINDOW_KEY,
      hidePoppedOutWorkspaces: true
    })
    const folderOnlyMarked = applySidebarWindowMarkers({
      rows: folderOnlyPlan.plan.render(new Set()),
      visibleWorktrees: folderOnlyPlan.visibleWorktrees,
      groupBy: 'repo',
      thisWindowKey: MAIN_WINDOW_KEY,
      ownership: folderOnlyLookup,
      repoMap: groupedRepoMap,
      repos: groupedRepos,
      collapsedGroups: new Set(),
      hasFilters: true,
      hidePoppedOut: true
    })
    expect(
      folderOnlyMarked.some((r) => r.type === 'header' && r.key === 'project-group:pg-folders')
    ).toBe(false)
  })
})
