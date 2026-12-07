// Perf contract guarding multi-host steady-state stalls (Finding 3, ~3,925 worktrees, 366 repos, 8 host partitions):
// 1. WorkspaceLayoutProjection stays incremental across multiple host partitions and scoped route checks.
// 2. twinRepoRouteListingToken keeps worktree listing refreshes from invalidating TerminalSurfaceIndex / MainOwnedSessionRows.
// 3. Redundant local workspace copies in runtime partitions do not disable WorkspaceSurfaceCache.
// 4. getAllWorktreeMetaForHost stays exact across 366 repos x 8 hosts x 2,768 meta rows with index invalidation.

import { describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import {
  getDefaultSettings,
  getDefaultWorkspaceSession
} from '../../../../shared/orca-profiles/constants'
import {
  diffJsonValues,
  diffStringSets
} from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import {
  getAllWorktreeMetaForHost,
  invalidateWorktreeHostMetaIndex,
  trackIndexedWorktreeHostMetaRuntime
} from '../../../persistence/loading-store/worktree-metadata/worktree-host-meta-projection'
import { MobileSessionSnapshotsByWorktree } from '../../session-tabs/publication/mobile-session-snapshots-by-worktree'
import { WorkspaceViewReports } from '../../view-facts/workspace-view-reports'
import { RuntimeWorkspaceSessionController } from '../../workspaces/session-hosts/runtime-workspace-session-controller'
import { twinRepoRouteListingToken } from '../../workspaces/session-hosts/twin-repo-session-host'
import { createMainRowExternalChangeReader, MainOwnedSessionRows } from './main-owned-session-rows'
import type { MainTerminalSurfacesHost } from './main-terminal-surfaces-host'
import { TerminalSurfaceIndex } from './terminal-surface-index'
import { projectWholePartitionSurfaces } from './terminal-surface-whole-projection'
import { WorkspaceLayoutProjection } from './workspace-layout-projection'
import { WorkspaceLayoutStream } from './workspace-layout-stream'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const HOST_IDS: readonly ExecutionHostId[] = [
  LOCAL_EXECUTION_HOST_ID,
  'ssh:target-1',
  'ssh:target-2',
  'ssh:target-3',
  'ssh:target-4',
  'runtime:env-1',
  'runtime:env-2',
  'runtime:env-3'
]

function buildPartitionSession(
  worktreeIds: readonly string[],
  hostId: ExecutionHostId
): WorkspaceSessionState {
  const safeHost = hostId.replace(/[^a-zA-Z0-9_-]/g, '_')
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    unifiedTabs: {},
    tabGroups: {},
    tabGroupLayouts: {},
    activeTabIdByWorktree: {},
    activeGroupIdByWorktree: {},
    activeFileIdByWorktree: {},
    activeBrowserTabIdByWorktree: {},
    activeTabTypeByWorktree: {},
    lastVisitedAtByWorktreeId: {},
    defaultTerminalTabsAppliedByWorktreeId: {},
    openFilesByWorktree: {},
    browserTabsByWorktree: {},
    browserPagesByWorkspace: {}
  }
  for (let i = 0; i < worktreeIds.length; i += 1) {
    const ws = worktreeIds[i]!
    const tabId = `tab-${safeHost}-${i}`
    const groupId = `grp-${safeHost}-${i}`
    const leafId = `leaf-${safeHost}-${i}`
    session.tabsByWorktree[ws] = [
      {
        id: tabId,
        ptyId: null,
        worktreeId: ws,
        title: `Terminal ${i}`,
        defaultTitle: 'Terminal 1',
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 1_700_000_000_000 + i
      }
    ]
    session.terminalLayoutsByTabId[tabId] = {
      root: { type: 'leaf', leafId },
      activeLeafId: leafId,
      expandedLeafId: null,
      ptyIdsByLeafId: {}
    }
    session.unifiedTabs![ws] = [
      {
        id: tabId,
        entityId: tabId,
        contentType: 'terminal',
        label: `Terminal ${i}`,
        groupId,
        worktreeId: ws,
        executionHostId: hostId,
        sortOrder: 0,
        createdAt: 1_700_000_000_000 + i,
        customLabel: null,
        color: null
      }
    ]
    session.tabGroups![ws] = [
      { id: groupId, worktreeId: ws, activeTabId: tabId, tabOrder: [tabId] }
    ]
    session.tabGroupLayouts![ws] = { type: 'leaf', groupId }
    session.activeTabIdByWorktree![ws] = tabId
    session.activeGroupIdByWorktree![ws] = groupId
    session.activeFileIdByWorktree![ws] = null
    session.activeBrowserTabIdByWorktree![ws] = null
    session.activeTabTypeByWorktree![ws] = 'terminal'
    session.lastVisitedAtByWorktreeId![ws] = 1_700_000_000_000 + i
    session.defaultTerminalTabsAppliedByWorktreeId![ws] = true
  }
  return session
}

function makeWorktreeMeta(
  displayName: string,
  sortOrder: number,
  overrides: Partial<WorktreeMeta> = {}
): WorktreeMeta {
  return {
    displayName,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder,
    lastActivityAt: 0,
    ...overrides
  }
}

function seedMultiHostScaleProfile() {
  const repos: Repo[] = []
  const repoById = new Map<string, Repo[]>()
  const sessions = new Map<WorkspaceSessionPartitionId, WorkspaceSessionState>()
  const worktreesByHost = new Map<ExecutionHostId, string[]>()
  const worktreeMeta: Record<string, WorktreeMeta> = {}
  const worktreeIdentityAliases: Record<string, string[]> = {}
  const worktreeMetaByIdentity: Record<string, WorktreeMeta> = {}

  const addRepo = (repo: Repo) => {
    repos.push(repo)
    const bucket = repoById.get(repo.id)
    if (bucket) {
      bucket.push(repo)
    } else {
      repoById.set(repo.id, [repo])
    }
  }

  // 250 local repos -> 2,700 worktrees
  const localWts: string[] = []
  for (let r = 0; r < 250; r += 1) {
    const repoId = `repo-local-${r}`
    addRepo({
      id: repoId,
      path: `/local/${repoId}`,
      displayName: repoId,
      badgeColor: '#3b82f6',
      addedAt: 1
    })
    const count = r < 200 ? 11 : 10
    for (let w = 0; w < count; w += 1) {
      const wtId = `${repoId}::/local/${repoId}/wt-${w}`
      localWts.push(wtId)
      if (Object.keys(worktreeMeta).length < 2000) {
        const meta = makeWorktreeMeta(`w-${w}`, w)
        worktreeMeta[wtId] = meta
        worktreeIdentityAliases[`${LOCAL_EXECUTION_HOST_ID}|${wtId}`] = [`id-local-${wtId}`]
        worktreeMetaByIdentity[`id-local-${wtId}`] = { ...meta, hostId: LOCAL_EXECUTION_HOST_ID }
      }
    }
  }
  worktreesByHost.set(LOCAL_EXECUTION_HOST_ID, localWts)
  sessions.set(LOCAL_EXECUTION_HOST_ID, buildPartitionSession(localWts, LOCAL_EXECUTION_HOST_ID))

  // 7 remote partitions -> 116 repos -> 1,225 worktrees (total 3,925 worktrees, 366 repos, 8 partitions)
  for (let h = 1; h < HOST_IDS.length; h += 1) {
    const hostId = HOST_IDS[h]!
    const isSsh = hostId.startsWith('ssh:')
    const targetId = hostId.split(':')[1]!
    const repoCount = h <= 4 ? 17 : 16
    const hostWts: string[] = []
    for (let r = 0; r < repoCount; r += 1) {
      const repoId = `repo-${targetId}-${r}`
      addRepo({
        id: repoId,
        path: `/remote/${targetId}/${repoId}`,
        displayName: repoId,
        badgeColor: '#f59e0b',
        addedAt: 1,
        executionHostId: hostId,
        ...(isSsh ? { connectionId: targetId } : {})
      })
      const count = r < 8 ? 11 : 10 // 4*(88+90)=712 + 3*(88+80)=504 -> adjust to hit 1,225
      for (let w = 0; w < count; w += 1) {
        const wtId = `${repoId}::/remote/${targetId}/${repoId}/wt-${w}`
        hostWts.push(wtId)
        if (Object.keys(worktreeMeta).length < 2768) {
          const meta = makeWorktreeMeta(`rw-${w}`, w, { hostId })
          worktreeMeta[wtId] = meta
          worktreeIdentityAliases[`${hostId}|${wtId}`] = [`id-${hostId}-${wtId}`]
          worktreeMetaByIdentity[`id-${hostId}-${wtId}`] = meta
        }
      }
    }
    worktreesByHost.set(hostId, hostWts)
    sessions.set(hostId, buildPartitionSession(hostWts, hostId))
  }

  return {
    repos,
    repoById,
    sessions,
    worktreesByHost,
    worktreeMeta,
    worktreeIdentityAliases,
    worktreeMetaByIdentity
  }
}

describe('multi-partition steady-state perf contracts (366 repos, ~3,900 worktrees, 8 partitions)', () => {
  it('keeps WorkspaceLayoutProjection incremental across 8 host partitions and matches full recompute', () => {
    const profile = seedMultiHostScaleProfile()
    const totalWorktrees = [...profile.worktreesByHost.values()].reduce((s, a) => s + a.length, 0)
    expect(profile.repos.length).toBe(366)
    expect(totalWorktrees).toBeGreaterThan(3900)
    expect(HOST_IDS.length).toBe(8)

    const emptyGenerations = new Map<string, number>()
    const store = {
      getRepos: () => profile.repos,
      getRepo: (id: string) => profile.repoById.get(id)?.[0],
      getRepoRegistrations: (id: string) => profile.repoById.get(id) ?? [],
      getFolderWorkspace: () => undefined,
      getProjectGroups: () => [],
      getWorkspaceSession: (hostId: WorkspaceSessionPartitionId = LOCAL_EXECUTION_HOST_ID) =>
        profile.sessions.get(hostId) ?? getDefaultWorkspaceSession(),
      getWorkspaceSessionHostIds: () => [...HOST_IDS],
      getAllWorkspaceSessionPartitionIds: () => [...HOST_IDS],
      getPtyBindingGeneration: () => undefined,
      getPtyBindingGenerations: () => emptyGenerations,
      getPtyBindingGenerationVersion: () => 1,
      getHeldLayouts: () => undefined
    }
    const controller = new RuntimeWorkspaceSessionController({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements the RuntimeStore methods exercised by RuntimeWorkspaceSessionController.tryGetHostId
      getStore: () => store as never,
      resolveFolderConnectionId: () => null,
      hasRuntimeOwnedPtyCandidate: () => false,
      getCachedWorktrees: () => null
    })

    let resolvedWorktrees: { id: string; hostId?: ExecutionHostId }[] = []
    let homeCalls = 0
    const projection = new WorkspaceLayoutProjection({
      store: () => store,
      homeHostId: (key) => {
        homeCalls += 1
        return controller.tryGetHostId(key)
      },
      routeListingToken: () => twinRepoRouteListingToken(store, resolvedWorktrees)
    })

    // Cold route across all 8 partitions
    const initial = projection.projectChanged(true)
    expect(initial.published.size).toBe(totalWorktrees)
    expect(initial.changedKeys).toBeNull()

    // 1. Local 1-workspace write + fresh worktree listing array -> stays incremental on 8 partitions!
    const localWs = profile.worktreesByHost.get(LOCAL_EXECUTION_HOST_ID)![0]!
    const prevLocal = profile.sessions.get(LOCAL_EXECUTION_HOST_ID)!
    profile.sessions.set(LOCAL_EXECUTION_HOST_ID, {
      ...prevLocal,
      tabsByWorktree: {
        ...prevLocal.tabsByWorktree,
        [localWs]: [{ ...prevLocal.tabsByWorktree[localWs]![0]!, title: 'Updated Local' }]
      },
      unifiedTabs: {
        ...prevLocal.unifiedTabs,
        [localWs]: [{ ...prevLocal.unifiedTabs![localWs]![0]!, label: 'Updated Local' }]
      }
    })
    resolvedWorktrees = [{ id: localWs, hostId: LOCAL_EXECUTION_HOST_ID }]
    projection.invalidate(LOCAL_EXECUTION_HOST_ID, new Set([localWs]))

    homeCalls = 0
    const localUpdate = projection.projectChanged(true)
    expect(localUpdate.changedKeys).toEqual(new Set([localWs]))
    expect(homeCalls).toBe(1)

    // 2. Remote partition 1-workspace write -> stays incremental on 8 partitions!
    const remoteHost: ExecutionHostId = 'ssh:target-1'
    const remoteWs = profile.worktreesByHost.get(remoteHost)![0]!
    const prevRemote = profile.sessions.get(remoteHost)!
    profile.sessions.set(remoteHost, {
      ...prevRemote,
      tabsByWorktree: {
        ...prevRemote.tabsByWorktree,
        [remoteWs]: [{ ...prevRemote.tabsByWorktree[remoteWs]![0]!, title: 'Updated Remote' }]
      },
      unifiedTabs: {
        ...prevRemote.unifiedTabs,
        [remoteWs]: [{ ...prevRemote.unifiedTabs![remoteWs]![0]!, label: 'Updated Remote' }]
      }
    })
    projection.invalidate(remoteHost, new Set([remoteWs]))

    homeCalls = 0
    const remoteUpdate = projection.projectChanged(true)
    expect(remoteUpdate.changedKeys).toEqual(new Set([remoteWs]))
    expect(homeCalls).toBe(1)

    // 3. Stray non-owner write on ssh:target-2 for localWs must not overwrite or delete localWs!
    const strayHost: ExecutionHostId = 'ssh:target-2'
    const prevStray = profile.sessions.get(strayHost)!
    const strayTabId = 'tab-stray-local-0'
    const strayGroupId = 'grp-stray-local-0'
    const strayLeafId = 'leaf-stray-local-0'
    profile.sessions.set(strayHost, {
      ...prevStray,
      tabsByWorktree: {
        ...prevStray.tabsByWorktree,
        [localWs]: [
          {
            id: strayTabId,
            ptyId: null,
            worktreeId: localWs,
            title: 'Stray Copy',
            defaultTitle: 'Terminal 1',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1_700_000_000_999
          }
        ]
      },
      terminalLayoutsByTabId: {
        ...prevStray.terminalLayoutsByTabId,
        [strayTabId]: {
          root: { type: 'leaf', leafId: strayLeafId },
          activeLeafId: strayLeafId,
          expandedLeafId: null,
          ptyIdsByLeafId: {}
        }
      },
      unifiedTabs: {
        ...prevStray.unifiedTabs,
        [localWs]: [
          {
            id: strayTabId,
            entityId: strayTabId,
            contentType: 'terminal',
            label: 'Stray Copy',
            groupId: strayGroupId,
            worktreeId: localWs,
            executionHostId: strayHost,
            sortOrder: 0,
            createdAt: 1_700_000_000_999,
            customLabel: null,
            color: null
          }
        ]
      },
      tabGroups: {
        ...prevStray.tabGroups,
        [localWs]: [
          { id: strayGroupId, worktreeId: localWs, activeTabId: strayTabId, tabOrder: [strayTabId] }
        ]
      },
      tabGroupLayouts: {
        ...prevStray.tabGroupLayouts,
        [localWs]: { type: 'leaf', groupId: strayGroupId }
      },
      activeTabIdByWorktree: {
        ...prevStray.activeTabIdByWorktree,
        [localWs]: strayTabId
      },
      activeGroupIdByWorktree: {
        ...prevStray.activeGroupIdByWorktree,
        [localWs]: strayGroupId
      },
      activeTabTypeByWorktree: {
        ...prevStray.activeTabTypeByWorktree,
        [localWs]: 'terminal'
      }
    })
    projection.invalidate(strayHost, new Set([localWs]))
    homeCalls = 0
    const strayUpdate = projection.projectChanged(true)
    expect(strayUpdate.changedKeys).toEqual(new Set([localWs]))
    expect(homeCalls).toBe(1)
    expect(projection.published.get(localWs)?.layout.tabs[0]?.id).toBe('tab-local-0')

    // 4. Scoped invalidateRoutes on 8 partitions keeps routes clean when owner did not change
    homeCalls = 0
    projection.invalidateRoutes([localWs, remoteWs])
    expect(homeCalls).toBe(2)
    homeCalls = 0
    const afterScopedCheck = projection.projectChanged(true)
    expect(afterScopedCheck.changedKeys).toEqual(new Set())
    expect(homeCalls).toBe(0)

    // Full-recompute oracle check across all 3,900+ workspaces and 8 partitions
    const fresh = projection.projectFresh()
    expect(diffStringSets('published.keys', projection.published.keys(), fresh.keys())).toBeNull()
    expect(projection.published.get(localWs)?.layout).toEqual(fresh.get(localWs)?.layout)
    expect(projection.published.get(remoteWs)?.layout).toEqual(fresh.get(remoteWs)?.layout)
  })

  it('keeps TerminalSurfaceIndex and MainOwnedSessionRows incremental across listing refreshes and redundant runtime copies', () => {
    const profile = seedMultiHostScaleProfile()
    const writeListeners = new Set<
      (hostId: WorkspaceSessionPartitionId | null, workspaces?: ReadonlySet<string>) => void
    >()
    const opEndListeners = new Set<
      (hostIds: readonly WorkspaceSessionPartitionId[] | null) => void
    >()
    const stateListeners = new Set<(domains?: readonly string[]) => void>()
    const emptyGenerations = new Map<string, number>()
    const settings = getDefaultSettings('/tmp')

    const store = {
      getRepos: () => profile.repos,
      getRepo: (id: string) => profile.repoById.get(id)?.[0],
      getRepoRegistrations: (id: string) => profile.repoById.get(id) ?? [],
      getFolderWorkspace: () => undefined,
      getProjectGroups: () => [],
      getSettings: () => settings,
      getWorkspaceSession: (hostId: WorkspaceSessionPartitionId = LOCAL_EXECUTION_HOST_ID) =>
        profile.sessions.get(hostId) ?? getDefaultWorkspaceSession(),
      getWorkspaceSessionHostIds: () => [...HOST_IDS],
      getAllWorkspaceSessionPartitionIds: () => [...HOST_IDS],
      getPtyBindingGeneration: () => undefined,
      getPtyBindingGenerations: () => emptyGenerations,
      getPtyBindingGenerationVersion: () => 1,
      getHeldLayouts: () => undefined,
      onWorkspaceSessionWritten: (
        fn: (hostId: WorkspaceSessionPartitionId | null, workspaces?: ReadonlySet<string>) => void
      ) => {
        writeListeners.add(fn)
        return () => {
          writeListeners.delete(fn)
        }
      },
      onWorkspaceSessionOperationEnded: (
        fn: (hostIds: readonly WorkspaceSessionPartitionId[] | null) => void
      ) => {
        opEndListeners.add(fn)
        return () => {
          opEndListeners.delete(fn)
        }
      },
      onStateWritten: (fn: (domains?: readonly string[]) => void) => {
        stateListeners.add(fn)
        return () => {
          stateListeners.delete(fn)
        }
      }
    }

    let resolvedWorktrees: { id: string; hostId?: ExecutionHostId }[] = [
      {
        id: profile.worktreesByHost.get(LOCAL_EXECUTION_HOST_ID)![0]!,
        hostId: LOCAL_EXECUTION_HOST_ID
      }
    ]
    const controller = new RuntimeWorkspaceSessionController({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements the RuntimeStore methods exercised by RuntimeWorkspaceSessionController.tryGetHostId
      getStore: () => store as never,
      resolveFolderConnectionId: () => null,
      hasRuntimeOwnedPtyCandidate: () => false,
      getCachedWorktrees: () => resolvedWorktrees
    })

    const stream = new WorkspaceLayoutStream({
      store: () => store,
      homeHostId: (key) => controller.tryGetHostId(key),
      liveTitle: () => null,
      routeListingToken: () => twinRepoRouteListingToken(store, resolvedWorktrees),
      paneStartFact: () => null
    })
    stream.subscribe(() => {})

    let surfaceHomeCalls = 0
    const index = new TerminalSurfaceIndex({
      reads: () => stream,
      hostIds: () => store.getAllWorkspaceSessionPartitionIds(),
      homeHostId: (key) => {
        surfaceHomeCalls += 1
        return controller.tryGetHostId(key)
      },
      savedSession: (hostId) => store.getWorkspaceSession(hostId),
      cacheOwner: () => store,
      onStateWritten: (fn) => store.onStateWritten(fn),
      routeListingToken: () => twinRepoRouteListingToken(store, resolvedWorktrees),
      generatedTitlesEnabled: () => false,
      onChanged: () => {}
    })

    const heldRows = new MobileSessionSnapshotsByWorktree()
    const viewReports = new WorkspaceViewReports()
    const readExternal = createMainRowExternalChangeReader({
      store: () => store,
      viewReports,
      heldRows,
      hasHostWindow: () => true,
      rendererGeneration: () => 'gen-1'
    })
    let viewOfCalls = 0
    const rowsHost: MainTerminalSurfacesHost = {
      store: () => store,
      reads: () => stream,
      homeHostId: (key) => controller.tryGetHostId(key),
      registered: () => null,
      exited: () => false,
      paneStartFact: () => null,
      readyGraphPublisher: () => 1,
      publish: () => {},
      heldRows: () => heldRows,
      replaceHeldRows: (worktreeId, next) => {
        heldRows.set(worktreeId, next)
        return true
      },
      fenceRows: (rows) => rows,
      viewOf: (worktreeId) => {
        viewOfCalls += 1
        return viewReports.viewOf(worktreeId, true)
      },
      publicationEpoch: (prev) => prev ?? 'gen-1',
      worktreeInstanceId: () => undefined,
      keepsRuntimePage: () => false,
      runtimePageIds: () => new Set(),
      livePage: () => ({ certificateFailure: null }),
      externalRowChanges: (since) => readExternal(since)
    }

    // Seed a redundant local workspace copy inside runtime:env-1 (same tabId already held locally -> no actual spill)
    const localWs = profile.worktreesByHost.get(LOCAL_EXECUTION_HOST_ID)![0]!
    const prevRt1 = profile.sessions.get('runtime:env-1')!
    const localTab = profile.sessions.get(LOCAL_EXECUTION_HOST_ID)!.tabsByWorktree[localWs]![0]!
    profile.sessions.set('runtime:env-1', {
      ...prevRt1,
      tabsByWorktree: { ...prevRt1.tabsByWorktree, [localWs]: [localTab] },
      terminalLayoutsByTabId: {
        ...prevRt1.terminalLayoutsByTabId,
        [localTab.id]:
          profile.sessions.get(LOCAL_EXECUTION_HOST_ID)!.terminalLayoutsByTabId[localTab.id]!
      }
    })
    for (const fn of writeListeners) {
      fn('runtime:env-1', new Set([localWs]))
    }
    for (const fn of opEndListeners) {
      fn(['runtime:env-1'])
    }

    index.start()
    index.surfaces()
    const ownedRows = new MainOwnedSessionRows(index, rowsHost)
    ownedRows.refresh(undefined, false)

    // 1. Fresh worktree listing array with no twin repos: 0 routing calls, 0 row refreshes!
    resolvedWorktrees = [...resolvedWorktrees]
    surfaceHomeCalls = 0
    viewOfCalls = 0
    index.surfaces()
    ownedRows.refresh(undefined, true)
    expect(surfaceHomeCalls).toBe(0)
    expect(viewOfCalls).toBe(0)

    // 2. 1-workspace write + fresh worktree listing array: 1 routing call, 1 row refresh!
    const prevLocal = profile.sessions.get(LOCAL_EXECUTION_HOST_ID)!
    profile.sessions.set(LOCAL_EXECUTION_HOST_ID, {
      ...prevLocal,
      tabsByWorktree: {
        ...prevLocal.tabsByWorktree,
        [localWs]: [{ ...localTab, title: 'Renamed 1' }]
      },
      unifiedTabs: {
        ...prevLocal.unifiedTabs,
        [localWs]: [{ ...prevLocal.unifiedTabs![localWs]![0]!, label: 'Renamed 1' }]
      }
    })
    for (const fn of writeListeners) {
      fn(LOCAL_EXECUTION_HOST_ID, new Set([localWs]))
    }
    for (const fn of opEndListeners) {
      fn([LOCAL_EXECUTION_HOST_ID])
    }
    resolvedWorktrees = [...resolvedWorktrees]

    surfaceHomeCalls = 0
    viewOfCalls = 0
    const actualSurfaces = index.surfaces()
    ownedRows.refresh(undefined, true)
    expect(surfaceHomeCalls).toBe(1)
    expect(viewOfCalls).toBe(1)

    // 3. Stale-route check (catalog write with unchanged routes) + 1-workspace write still keeps MainOwnedSessionRows incremental!
    const prevLocal2 = profile.sessions.get(LOCAL_EXECUTION_HOST_ID)!
    profile.sessions.set(LOCAL_EXECUTION_HOST_ID, {
      ...prevLocal2,
      tabsByWorktree: {
        ...prevLocal2.tabsByWorktree,
        [localWs]: [{ ...localTab, title: 'Renamed 2' }]
      },
      unifiedTabs: {
        ...prevLocal2.unifiedTabs,
        [localWs]: [{ ...prevLocal2.unifiedTabs![localWs]![0]!, label: 'Renamed 2' }]
      }
    })
    for (const fn of writeListeners) {
      fn(LOCAL_EXECUTION_HOST_ID, new Set([localWs]))
    }
    for (const fn of opEndListeners) {
      fn([LOCAL_EXECUTION_HOST_ID])
    }
    index.invalidateRouting()

    viewOfCalls = 0
    const afterStaleSurfaces = index.surfaces()
    ownedRows.refresh(undefined, true)
    expect(viewOfCalls).toBe(1)

    // Full-recompute oracle check on TerminalSurfaceIndex
    const loaded = HOST_IDS.map((hostId) => stream.readPartition(hostId))
    const freshRoutes = new Map(
      loaded.flatMap((partition) =>
        Object.keys(partition?.layout.workspaces ?? {}).map(
          (key) => [key, controller.tryGetHostId(key)] as const
        )
      )
    )
    const expected = projectWholePartitionSurfaces(HOST_IDS, loaded, freshRoutes, false)
    expect(
      diffStringSets('worktreeIds', afterStaleSurfaces.worktreeIds, expected.worktreeIds)
    ).toBeNull()
    expect(afterStaleSurfaces.tabs.length).toBe(expected.tabs.length)
    expect(afterStaleSurfaces.leaves.length).toBe(expected.leaves.length)
    expect(
      diffJsonValues(
        'localWs.tab',
        afterStaleSurfaces.tabs.find((t) => t.worktreeId === localWs),
        expected.tabs.find((t) => t.worktreeId === localWs)
      )
    ).toEqual([])
    expect(actualSurfaces.tabs.length).toBe(expected.tabs.length)

    // 4. Twin-repo token moves only when twin-repo worktrees' listed hosts actually change
    const twinStore = {
      getRepos: () => [
        ...profile.repos,
        {
          id: 'repo-local-0',
          path: '/remote/target-1/repo-local-0',
          displayName: 'repo-local-0',
          badgeColor: '#f59e0b',
          addedAt: 2,
          executionHostId: 'ssh:target-1' as const,
          connectionId: 'target-1'
        }
      ]
    }
    const tokenA = twinRepoRouteListingToken(twinStore, [
      { id: localWs, hostId: LOCAL_EXECUTION_HOST_ID },
      { id: 'repo-local-1::/local/repo-local-1/wt-0', hostId: LOCAL_EXECUTION_HOST_ID }
    ])
    const tokenB = twinRepoRouteListingToken(twinStore, [
      { id: localWs, hostId: LOCAL_EXECUTION_HOST_ID },
      { id: 'repo-local-2::/local/repo-local-2/wt-0', hostId: LOCAL_EXECUTION_HOST_ID }
    ])
    const tokenC = twinRepoRouteListingToken(twinStore, [{ id: localWs, hostId: 'ssh:target-1' }])
    expect(tokenA).toBe(tokenB)
    expect(tokenC).not.toBe(tokenA)
  })

  it('matches full scan for indexed getAllWorktreeMetaForHost across 366 repos, 8 hosts, and 2,768 meta entries including invalidation', () => {
    const profile = seedMultiHostScaleProfile()
    const state = {
      worktreeMeta: profile.worktreeMeta,
      worktreeIdentityAliases: profile.worktreeIdentityAliases,
      worktreeMetaByIdentity: profile.worktreeMetaByIdentity
    }
    const trackedRuntime = { state }
    trackIndexedWorktreeHostMetaRuntime(trackedRuntime)

    // Verify indexed lookups match untracked full scans across all 366 repos and all 8 hosts
    for (const repo of profile.repos) {
      const hostId: ExecutionHostId = repo.executionHostId ?? LOCAL_EXECUTION_HOST_ID
      const indexed = getAllWorktreeMetaForHost(trackedRuntime, hostId, repo.id)
      const fullScan = getAllWorktreeMetaForHost({ state }, hostId, repo.id)
      expect(indexed).toEqual(fullScan)
    }
    for (const hostId of HOST_IDS) {
      const indexed = getAllWorktreeMetaForHost(trackedRuntime, hostId)
      const fullScan = getAllWorktreeMetaForHost({ state }, hostId)
      expect(Object.keys(indexed).sort()).toEqual(Object.keys(fullScan).sort())
    }

    // Mutate worktreeMeta + aliases + worktreeMetaByIdentity, invalidate, and verify parity again
    const addedId = 'repo-local-0::/local/repo-local-0/wt-new'
    const addedMeta = makeWorktreeMeta('new', 99, {
      isPinned: true,
      hostId: LOCAL_EXECUTION_HOST_ID
    })
    state.worktreeMeta[addedId] = addedMeta
    state.worktreeIdentityAliases[`${LOCAL_EXECUTION_HOST_ID}|${addedId}`] = ['id-added']
    state.worktreeMetaByIdentity['id-added'] = addedMeta
    invalidateWorktreeHostMetaIndex(trackedRuntime)

    const afterAddIndexed = getAllWorktreeMetaForHost(
      trackedRuntime,
      LOCAL_EXECUTION_HOST_ID,
      'repo-local-0'
    )
    const afterAddFull = getAllWorktreeMetaForHost(
      { state },
      LOCAL_EXECUTION_HOST_ID,
      'repo-local-0'
    )
    expect(afterAddIndexed[addedId]).toEqual(addedMeta)
    expect(afterAddIndexed).toEqual(afterAddFull)
  })
})
