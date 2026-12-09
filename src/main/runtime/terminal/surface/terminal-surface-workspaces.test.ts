// Main's surfaces kept per workspace across writes must equal surfaces projected afresh, or a pane main moved goes unpublished.

import { describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { applyCommandToSession } from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import {
  addTerminal,
  fleet,
  key,
  leaf
} from '../../../persistence/terminal-topology/pane-admission/pane-admission-slice.test-fixture'
import { twinRepoRouteListingToken } from '../../workspaces/session-hosts/twin-repo-session-host'
import { projectRuntimeSurfaces } from '../records/runtime-leaf-record-projection'
import {
  readLayoutFallbackCounter,
  resetLayoutFallbackCounters
} from '../../../../shared/workspace-layout/layout-fallback-counters'
import { TerminalSurfaceIndex } from './terminal-surface-index'
import { projectWholePartitionSurfaces } from './terminal-surface-whole-projection'
import { assembleWorkspaceSurfaces, WorkspaceSurfaceCache } from './terminal-surface-workspaces'
import { WorkspaceLayoutProjection } from './workspace-layout-projection'
import {
  loadWholePartition,
  reloadWorkspaces,
  type PartitionLoad
} from './workspace-layout-partition-reload'
import type { WorkspaceLayoutReads } from './workspace-layout-stream'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const WRITES: LayoutCommand[] = [
  { type: 'renameTab', workspace: key(3), tabId: 't3', kind: 'custom', title: 'renamed' },
  { type: 'splitPane', workspace: key(4), tabId: 't4', leafId: leaf(4), direction: 'vertical' },
  { type: 'closeTabs', workspace: key(5), tabIds: ['t5'] },
  { type: 'createTerminalTab', workspace: key(40), tabId: 'n1', leafId: leaf(800) },
  { type: 'createTerminalTab', workspace: key(6), tabId: 'n2', leafId: leaf(801) }
]

function indexOver(read: () => PartitionLoad): TerminalSurfaceIndex {
  const reads: WorkspaceLayoutReads = {
    readPartition: () => read().loaded,
    onLayoutOperationCommitted: () => () => {}
  }
  return new TerminalSurfaceIndex({
    reads: () => reads,
    hostIds: () => [LOCAL_EXECUTION_HOST_ID],
    homeHostId: () => LOCAL_EXECUTION_HOST_ID,
    generatedTitlesEnabled: () => false,
    onChanged: () => {}
  })
}

describe('main surfaces kept per workspace', () => {
  it('match a fresh projection after each write, and keep their object when nothing moved', () => {
    let session = fleet()
    let load = loadWholePartition(LOCAL_EXECUTION_HOST_ID, session, nameBasedLoadContext())
    const kept = indexOver(() => load)
    const first = kept.surfaces()
    expect(kept.surfaces()).toBe(first)

    for (const command of WRITES) {
      const change = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, session, command)
      session = change.session!
      const reloaded = reloadWorkspaces(
        LOCAL_EXECUTION_HOST_ID,
        load,
        session,
        new Set(change.workspaces ?? []),
        nameBasedLoadContext()
      )
      expect(reloaded).not.toBeNull()
      load = reloaded!.load

      const fresh = indexOver(() => load).surfaces()
      const surfaces = kept.surfaces()
      expect(surfaces.tabs).toEqual(fresh.tabs)
      expect(surfaces.leaves).toEqual(fresh.leaves)
      expect([...surfaces.paneFacts]).toEqual([...fresh.paneFacts])
      expect([...surfaces.worktreeIds]).toEqual([...fresh.worktreeIds])
      // The per-workspace projection lists what the whole-partition projection lists.
      const whole = projectRuntimeSurfaces([load.loaded], false)
      expect(surfaces.tabs).toEqual([...whole.tabs.values()])
    }

    // A rename that changes no surface keeps the published object, so nothing is reinstalled.
    const before = kept.surfaces()
    const change = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, session, {
      type: 'setTabProps',
      workspace: key(7),
      tabId: 't7',
      color: 'red'
    })
    load = reloadWorkspaces(
      LOCAL_EXECUTION_HOST_ID,
      load,
      change.session!,
      new Set(change.workspaces ?? []),
      nameBasedLoadContext()
    )!.load
    expect(kept.surfaces()).toBe(before)
  })
})

describe('main surfaces with spilled runtime tabs and duplicate tab IDs', () => {
  it('keeps spilled runtime tabs incremental and drops cached shares only on duplicate owned tab IDs', () => {
    const load = loadWholePartition(LOCAL_EXECUTION_HOST_ID, fleet(), nameBasedLoadContext()).loaded
    const server = toRuntimeExecutionHostId('env-1')
    const hostIds: ExecutionHostId[] = [LOCAL_EXECUTION_HOST_ID, server]
    const routes = new Map<string, ExecutionHostId | null>(
      Object.keys(load.layout.workspaces).map((key) => [key, LOCAL_EXECUTION_HOST_ID])
    )
    const cache = new WorkspaceSurfaceCache()
    const first = cache.shares(hostIds, [load, null], routes, false)!
    expect(cache.shares(hostIds, [load, null], routes, false)![0]).toBe(first[0])

    // Identical redundant copies already held locally do not spill, so cached shares stay exact.
    expect(cache.shares(hostIds, [load, load], routes, false)![0]).toBe(first[0])

    // Spilled local tabs in a runtime:* partition stay incremental and match projectWholePartitionSurfaces.
    const spilledShares = cache.shares(hostIds, [null, load], routes, false)
    expect(spilledShares).not.toBeNull()
    const assembledSpilled = assembleWorkspaceSurfaces(spilledShares!)
    const wholeSpilled = projectWholePartitionSurfaces(hostIds, [null, load], routes, false)
    expect(assembledSpilled.tabs).toEqual(wholeSpilled.tabs)
    expect(assembledSpilled.leaves).toEqual(wholeSpilled.leaves)
    expect([...assembledSpilled.paneFacts]).toEqual([...wholeSpilled.paneFacts])
    expect([...assembledSpilled.worktreeIds]).toEqual([...wholeSpilled.worktreeIds])
    // Spill shares are cached across unchanged reads.
    expect(cache.shares(hostIds, [null, load], routes, false)![0]).toBe(spilledShares![0])

    // Duplicate tab id across two owned partitions still forces whole projection and clears cached shares.
    const sshHost: ExecutionHostId = 'ssh:dup-1'
    const dupSession = emptyMultiHostSession()
    const dupWs = key(99)
    addTerminal(dupSession, dupWs, 't3', [leaf(991)])
    const dupLoad = loadWholePartition(sshHost, dupSession, nameBasedLoadContext()).loaded
    const dupRoutes = new Map(routes)
    dupRoutes.set(dupWs, sshHost)
    const beforeDup = cache.shares(hostIds, [load, null], routes, false)![0]
    expect(
      cache.shares([LOCAL_EXECUTION_HOST_ID, sshHost], [load, dupLoad], dupRoutes, false)
    ).toBeNull()
    expect(cache.shares(hostIds, [load, null], routes, false)![0]).not.toBe(beforeDup)
  })

  it('falls back to whole projection when two replaced workspaces gain the same new tab id in one batch', () => {
    const base = fleet()
    let load = loadWholePartition(LOCAL_EXECUTION_HOST_ID, base, nameBasedLoadContext())
    const kept = indexOver(() => load)
    kept.surfaces()

    // Inject the same new terminal tab id into two workspaces in one partial reload batch.
    const sharedTabId = 'dup-batch-tab'
    const makeRow = (ws: string) => ({
      id: sharedTabId,
      ptyId: null,
      worktreeId: ws,
      title: sharedTabId,
      defaultTitle: sharedTabId,
      customTitle: null,
      color: null,
      sortOrder: 9,
      createdAt: 100
    })
    const mutated = {
      ...base,
      tabsByWorktree: {
        ...base.tabsByWorktree,
        [key(3)]: [...base.tabsByWorktree[key(3)]!, makeRow(key(3))],
        [key(4)]: [...base.tabsByWorktree[key(4)]!, makeRow(key(4))]
      },
      terminalLayoutsByTabId: {
        ...base.terminalLayoutsByTabId,
        [sharedTabId]: {
          root: { type: 'leaf' as const, leafId: leaf(990) },
          activeLeafId: leaf(990),
          expandedLeafId: null,
          ptyIdsByLeafId: {}
        }
      }
    }
    const reloaded = reloadWorkspaces(
      LOCAL_EXECUTION_HOST_ID,
      load,
      mutated,
      new Set([key(3), key(4)]),
      nameBasedLoadContext()
    )
    expect(reloaded).not.toBeNull()
    load = reloaded!.load

    const surfaces = kept.surfaces()
    const fresh = indexOver(() => load).surfaces()
    expect(surfaces.tabs).toEqual(fresh.tabs)
    expect(surfaces.leaves).toEqual(fresh.leaves)
    expect(surfaces.tabs.filter((tab) => tab.tabId === sharedTabId)).toHaveLength(1)
  })
})

function emptyMultiHostSession(): WorkspaceSessionState {
  return {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: {},
    tabGroups: {},
    tabGroupLayouts: {},
    activeTabIdByWorktree: {},
    activeGroupIdByWorktree: {},
    activeTabTypeByWorktree: {}
  }
}

describe('multi-host small fixture with active layout-cache oracles (<= 64 workspaces)', () => {
  it('runs multi-host incremental projection, key re-homing, scoped route checks, and twin-token cache invalidation', () => {
    const sshHost: ExecutionHostId = 'ssh:target-1'
    const runtimeHost = toRuntimeExecutionHostId('env-1')
    const hosts: readonly ExecutionHostId[] = [LOCAL_EXECUTION_HOST_ID, sshHost, runtimeHost]

    const localWs = key(1)
    const sshWs = key(2)
    const runtimeWs = key(3)
    const localSession = emptyMultiHostSession()
    const sshSession = emptyMultiHostSession()
    const runtimeSession = emptyMultiHostSession()
    addTerminal(localSession, localWs, 't-local', [leaf(1)])
    addTerminal(sshSession, sshWs, 't-ssh', [leaf(2)])
    addTerminal(sshSession, localWs, 't-rehomed', [leaf(4)])
    addTerminal(runtimeSession, runtimeWs, 't-runtime', [leaf(3)])

    const sessions = new Map<ExecutionHostId, ReturnType<typeof getDefaultWorkspaceSession>>([
      [LOCAL_EXECUTION_HOST_ID, localSession],
      [sshHost, sshSession],
      [runtimeHost, runtimeSession]
    ])
    const homes = new Map<string, ExecutionHostId>([
      [localWs, LOCAL_EXECUTION_HOST_ID],
      [sshWs, sshHost],
      [runtimeWs, runtimeHost]
    ])
    const stateListeners = new Set<(domains?: readonly string[]) => void>()
    let repos: { id: string; connectionId?: string; executionHostId?: ExecutionHostId }[] = [
      { id: 'repo-1' },
      { id: 'repo-2', connectionId: 'target-1', executionHostId: sshHost }
    ]
    let getReposCalls = 0
    const store = {
      getRepos: () => {
        getReposCalls += 1
        return repos
      },
      getWorkspaceSession: (hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID) =>
        sessions.get(hostId) ?? getDefaultWorkspaceSession(),
      getWorkspaceSessionHostIds: () => [...hosts],
      getAllWorkspaceSessionPartitionIds: () => [...hosts],
      getPtyBindingGeneration: () => undefined,
      getPtyBindingGenerations: () => new Map<string, number>(),
      getPtyBindingGenerationVersion: () => 1,
      getHeldLayouts: () => undefined,
      onStateWritten: (fn: (domains?: readonly string[]) => void) => {
        stateListeners.add(fn)
        return () => {
          stateListeners.delete(fn)
        }
      }
    }
    const listing: { id: string; hostId: ExecutionHostId }[] = [
      { id: localWs, hostId: LOCAL_EXECUTION_HOST_ID }
    ]
    let homeCalls = 0
    const projection = new WorkspaceLayoutProjection({
      store: () => store,
      homeHostId: (ws) => {
        homeCalls += 1
        return homes.get(ws) ?? null
      },
      routeListingToken: () => twinRepoRouteListingToken(store, listing)
    })

    const initial = projection.projectChanged(true)
    expect(initial.changedKeys).toBeNull()
    expect(initial.published.size).toBe(3)
    expect(getReposCalls).toBe(1)

    // Repeated steady-state token reads hit the cached twin-repo set (0 extra getRepos calls when oracle is off).
    const callsBeforeSteady = getReposCalls
    for (let i = 0; i < 20; i += 1) {
      const nextListing: { id: string; hostId: ExecutionHostId }[] = [
        { id: localWs, hostId: LOCAL_EXECUTION_HOST_ID }
      ]
      twinRepoRouteListingToken(store, nextListing)
    }
    if (process.env.ORCA_LAYOUT_CACHE_ORACLE !== '1') {
      expect(getReposCalls).toBe(callsBeforeSteady)
    }

    // 1. Multi-host incremental writes on both local and remote partitions.
    const renamedSsh = applyCommandToSession(sshHost, sessions.get(sshHost)!, {
      type: 'renameTab',
      workspace: sshWs,
      tabId: 't-ssh',
      kind: 'custom',
      title: 'SSH Renamed'
    })
    sessions.set(sshHost, renamedSsh.session!)
    projection.invalidate(sshHost, new Set([sshWs]))
    homeCalls = 0
    const sshUpdate = projection.projectChanged(true)
    expect(sshUpdate.changedKeys).toEqual(new Set([sshWs]))
    if (process.env.ORCA_LAYOUT_CACHE_ORACLE !== '1') {
      expect(homeCalls).toBe(1)
    }

    // 2. Scoped route check on multiple hosts stays clean when owners did not move.
    homeCalls = 0
    projection.invalidateRoutes([localWs, sshWs, runtimeWs])
    expect(homeCalls).toBe(3)
    const noMove = projection.projectChanged(true)
    expect(noMove.changedKeys).toEqual(new Set())

    // 3. Re-home localWs to sshHost and add a twin repo; invalidating repos + routes moves it cleanly.
    repos = [...repos, { id: 'repo-1', connectionId: 'target-1', executionHostId: sshHost }]
    for (const fn of stateListeners) {
      fn(['repos'])
    }
    homes.set(localWs, sshHost)
    const renamedRehomed = applyCommandToSession(sshHost, sessions.get(sshHost)!, {
      type: 'renameTab',
      workspace: localWs,
      tabId: 't-rehomed',
      kind: 'custom',
      title: 'Rehomed Title'
    })
    sessions.set(sshHost, renamedRehomed.session!)
    projection.invalidate(sshHost, new Set([localWs]))
    projection.invalidateRoutes([localWs])
    const afterRehome = projection.projectChanged(true)
    expect(afterRehome.published.get(localWs)?.layout.tabs[0]?.id).toBe('t-rehomed')
    expect(afterRehome.published.get(localWs)?.layout).toEqual(
      projection.projectFresh().get(localWs)?.layout
    )
  })

  it('unmasks a redundant runtime-partition copy when the local tab is closed', () => {
    const runtimeHost = toRuntimeExecutionHostId('env-1')
    const hosts: readonly ExecutionHostId[] = [LOCAL_EXECUTION_HOST_ID, runtimeHost]
    const ws = key(1)
    const otherWs = key(2)

    let localSession = emptyMultiHostSession()
    addTerminal(localSession, ws, 'tab-local-0', [leaf(10)])
    addTerminal(localSession, ws, 'tab-local-keep', [leaf(12)])
    addTerminal(localSession, otherWs, 'tab-other-0', [leaf(11)])
    const runtimeSession = emptyMultiHostSession()
    addTerminal(runtimeSession, ws, 'tab-local-0', [leaf(10)])

    let localLoad = loadWholePartition(
      LOCAL_EXECUTION_HOST_ID,
      localSession,
      nameBasedLoadContext()
    )
    const runtimeLoad = loadWholePartition(runtimeHost, runtimeSession, nameBasedLoadContext())
    const reads: WorkspaceLayoutReads = {
      readPartition: (hostId) =>
        hostId === LOCAL_EXECUTION_HOST_ID ? localLoad.loaded : runtimeLoad.loaded,
      onLayoutOperationCommitted: () => () => {}
    }
    const index = new TerminalSurfaceIndex({
      reads: () => reads,
      hostIds: () => [...hosts],
      homeHostId: () => LOCAL_EXECUTION_HOST_ID,
      generatedTitlesEnabled: () => false,
      onChanged: () => {}
    })

    // Initially tab-local-0 is held in local, so the runtime copy is redundant (no spill).
    const initial = index.surfaces()
    expect(initial.tabs.map((tab) => tab.tabId)).toEqual([
      'tab-local-keep',
      'tab-local-0',
      'tab-other-0'
    ])

    // Close tab-local-0 in local: removedHeldTabOrPty must bail out of incremental assembly and unmask the runtime spill.
    const closed = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, localSession, {
      type: 'closeTabs',
      workspace: ws,
      tabIds: ['tab-local-0']
    })
    localSession = closed.session!
    const reloaded = reloadWorkspaces(
      LOCAL_EXECUTION_HOST_ID,
      localLoad,
      localSession,
      new Set(closed.workspaces ?? []),
      nameBasedLoadContext()
    )
    expect(reloaded).not.toBeNull()
    localLoad = reloaded!.load

    const afterClose = index.surfaces()
    const routes = new Map<string, ExecutionHostId | null>([
      [ws, LOCAL_EXECUTION_HOST_ID],
      [otherWs, LOCAL_EXECUTION_HOST_ID]
    ])
    const whole = projectWholePartitionSurfaces(
      hosts,
      [localLoad.loaded, runtimeLoad.loaded],
      routes,
      false
    )
    expect(afterClose.tabs).toEqual(whole.tabs)
    expect(afterClose.leaves).toEqual(whole.leaves)
    expect(afterClose.tabs.some((tab) => tab.tabId === 'tab-local-0')).toBe(true)
  })

  it('keeps incremental projection active with legacy spilled entries across paired-host updates, local edits, deletions, and spill transitions', () => {
    const rt1 = toRuntimeExecutionHostId('env-1')
    const rt2 = toRuntimeExecutionHostId('env-2')
    const hosts: readonly ExecutionHostId[] = [LOCAL_EXECUTION_HOST_ID, rt1, rt2]

    const localWs1 = key(1)
    const localWs2 = key(2)
    const localDeleteWs = key(3)
    const spilledFolderWs = 'folder:legacy-folder-1'
    const spilledOnlyWs = key(4)
    const rt1Ws1 = key(10)
    const rt1WsNew = key(11)
    const rt2Ws1 = key(20)

    let localSession = emptyMultiHostSession()
    addTerminal(localSession, localWs1, 'tab-l1', [leaf(101)])
    addTerminal(localSession, localWs2, 'tab-l2-shadow', [leaf(102)])
    addTerminal(localSession, localWs2, 'tab-l2-keep', [leaf(103)])
    addTerminal(localSession, localDeleteWs, 'tab-l3-del', [leaf(104)])

    // rt1 holds remote workspaces + 2 legacy spilled local entries (including a folder:* workspace + a shadowed copy).
    let rt1Session = emptyMultiHostSession()
    addTerminal(rt1Session, rt1Ws1, 'tab-r1-1', [leaf(201)])
    addTerminal(rt1Session, spilledFolderWs, 'tab-spill-folder', [leaf(301)])
    addTerminal(rt1Session, localWs2, 'tab-l2-shadow', [leaf(102)])
    addTerminal(rt1Session, localWs2, 'tab-l2-spilled', [leaf(302)])

    // rt2 holds remote workspaces + spilled entries including a duplicate of tab-spill-folder (must be deduped).
    let rt2Session = emptyMultiHostSession()
    addTerminal(rt2Session, rt2Ws1, 'tab-r2-1', [leaf(202)])
    addTerminal(rt2Session, spilledFolderWs, 'tab-spill-folder', [leaf(301)])
    addTerminal(rt2Session, spilledOnlyWs, 'tab-spill-only', [leaf(303)])

    let localLoad = loadWholePartition(
      LOCAL_EXECUTION_HOST_ID,
      localSession,
      nameBasedLoadContext()
    )
    let rt1Load = loadWholePartition(rt1, rt1Session, nameBasedLoadContext())
    let rt2Load = loadWholePartition(rt2, rt2Session, nameBasedLoadContext())

    const homes = new Map<string, ExecutionHostId>([
      [localWs1, LOCAL_EXECUTION_HOST_ID],
      [localWs2, LOCAL_EXECUTION_HOST_ID],
      [localDeleteWs, LOCAL_EXECUTION_HOST_ID],
      [spilledFolderWs, LOCAL_EXECUTION_HOST_ID],
      [spilledOnlyWs, LOCAL_EXECUTION_HOST_ID],
      [rt1Ws1, rt1],
      [rt1WsNew, rt1],
      [rt2Ws1, rt2]
    ])
    const reads: WorkspaceLayoutReads = {
      readPartition: (hostId) =>
        hostId === LOCAL_EXECUTION_HOST_ID
          ? localLoad.loaded
          : hostId === rt1
            ? rt1Load.loaded
            : rt2Load.loaded,
      onLayoutOperationCommitted: () => () => {}
    }
    const index = new TerminalSurfaceIndex({
      reads: () => reads,
      hostIds: () => [...hosts],
      homeHostId: (ws) => homes.get(ws) ?? null,
      generatedTitlesEnabled: () => false,
      onChanged: () => {}
    })

    const assertMatchesOracle = (label: string) => {
      const actual = index.surfaces()
      const loaded = [localLoad.loaded, rt1Load.loaded, rt2Load.loaded]
      const freshRoutes = new Map<string, ExecutionHostId | null>(
        loaded.flatMap((p) =>
          Object.keys(p.layout.workspaces).map((k) => [k, homes.get(k) ?? null])
        )
      )
      const expected = projectWholePartitionSurfaces(hosts, loaded, freshRoutes, false)
      expect(actual.tabs, `${label}: tabs`).toEqual(expected.tabs)
      expect(actual.leaves, `${label}: leaves`).toEqual(expected.leaves)
      expect([...actual.paneFacts], `${label}: paneFacts`).toEqual([...expected.paneFacts])
      expect([...actual.worktreeIds].sort(), `${label}: worktreeIds`).toEqual(
        [...expected.worktreeIds].sort()
      )
      return actual
    }

    // Cold boot seeds incremental state INCLUDING the 3 active spilled tabs (deduped across rt1/rt2).
    const initial = assertMatchesOracle('initial')
    expect(initial.tabs.map((t) => t.tabId)).toContain('tab-spill-folder')
    expect(initial.tabs.map((t) => t.tabId)).toContain('tab-l2-spilled')
    expect(initial.tabs.map((t) => t.tabId)).toContain('tab-spill-only')
    expect(initial.tabs.filter((t) => t.tabId === 'tab-spill-folder')).toHaveLength(1)

    resetLayoutFallbackCounters()

    // 1. Steady-state paired-host update on rt1 (existing remote workspace): 0 fallbacks, identical surfaces object!
    const rt1Rename = applyCommandToSession(rt1, rt1Session, {
      type: 'renameTab',
      workspace: rt1Ws1,
      tabId: 'tab-r1-1',
      kind: 'custom',
      title: 'Remote Updated'
    })
    rt1Session = rt1Rename.session!
    rt1Load = reloadWorkspaces(
      rt1,
      rt1Load,
      rt1Session,
      new Set(rt1Rename.workspaces ?? []),
      nameBasedLoadContext()
    )!.load
    const afterRt1Edit = assertMatchesOracle('rt1-edit')
    expect(afterRt1Edit).toBe(initial)
    expect(readLayoutFallbackCounter('surface_index.routes_rebuild')).toBe(0)
    expect(readLayoutFallbackCounter('surface_index.full_shares_rebuild')).toBe(0)
    expect(readLayoutFallbackCounter('surface_index.whole_projection_fallback')).toBe(0)

    // 2. Paired-host adds a brand-new remote workspace on rt1: still 0 fallbacks!
    const rt1Create = applyCommandToSession(rt1, rt1Session, {
      type: 'createTerminalTab',
      workspace: rt1WsNew,
      tabId: 'tab-r1-new',
      leafId: leaf(211)
    })
    rt1Session = rt1Create.session!
    rt1Load = reloadWorkspaces(
      rt1,
      rt1Load,
      rt1Session,
      new Set(rt1Create.workspaces ?? []),
      nameBasedLoadContext()
    )!.load
    expect(assertMatchesOracle('rt1-new-ws')).toBe(initial)
    expect(readLayoutFallbackCounter('surface_index.full_shares_rebuild')).toBe(0)
    expect(readLayoutFallbackCounter('surface_index.whole_projection_fallback')).toBe(0)

    // 3. Local workspace edit while spilled entries exist: 0 fallbacks!
    const localRename = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, localSession, {
      type: 'renameTab',
      workspace: localWs1,
      tabId: 'tab-l1',
      kind: 'custom',
      title: 'Local Renamed'
    })
    localSession = localRename.session!
    localLoad = reloadWorkspaces(
      LOCAL_EXECUTION_HOST_ID,
      localLoad,
      localSession,
      new Set(localRename.workspaces ?? []),
      nameBasedLoadContext()
    )!.load
    const afterLocalEdit = assertMatchesOracle('local-edit')
    expect(afterLocalEdit.tabs.find((t) => t.tabId === 'tab-l1')?.title).toBe('Local Renamed')
    expect(readLayoutFallbackCounter('surface_index.routes_rebuild')).toBe(0)
    expect(readLayoutFallbackCounter('surface_index.full_shares_rebuild')).toBe(0)
    expect(readLayoutFallbackCounter('surface_index.whole_projection_fallback')).toBe(0)

    // 4. Delete unrelated local workspace while trailing spill shares exist: 0 fallbacks and spills preserved!
    const { [localDeleteWs]: _dt, ...remTabs } = localSession.tabsByWorktree
    const { [localDeleteWs]: _du, ...remUnified } = localSession.unifiedTabs!
    const { [localDeleteWs]: _dg, ...remGroups } = localSession.tabGroups!
    const { [localDeleteWs]: _dl, ...remLayouts } = localSession.tabGroupLayouts!
    localSession = {
      ...localSession,
      tabsByWorktree: remTabs,
      unifiedTabs: remUnified,
      tabGroups: remGroups,
      tabGroupLayouts: remLayouts
    }
    localLoad = reloadWorkspaces(
      LOCAL_EXECUTION_HOST_ID,
      localLoad,
      localSession,
      new Set([localDeleteWs]),
      nameBasedLoadContext()
    )!.load
    const afterLocalDelete = assertMatchesOracle('local-delete')
    expect(afterLocalDelete.tabs.map((t) => t.tabId)).toContain('tab-spill-folder')
    expect(afterLocalDelete.tabs.map((t) => t.tabId)).toContain('tab-spill-only')
    expect(readLayoutFallbackCounter('surface_index.full_shares_rebuild')).toBe(0)
    expect(readLayoutFallbackCounter('surface_index.whole_projection_fallback')).toBe(0)

    // 4b. Paired server rewrites legacy spilled entries on every tick (active spill rename, unchanged rewrite, and shadowed rt2 rewrite): 0 fallbacks even after local deletion shifted spill indices!
    const spillRename = applyCommandToSession(rt1, rt1Session, {
      type: 'renameTab',
      workspace: spilledFolderWs,
      tabId: 'tab-spill-folder',
      kind: 'custom',
      title: 'Spilled Folder Updated'
    })
    rt1Session = spillRename.session!
    rt1Load = reloadWorkspaces(
      rt1,
      rt1Load,
      rt1Session,
      new Set(spillRename.workspaces ?? []),
      nameBasedLoadContext()
    )!.load
    const afterSpillRename = assertMatchesOracle('rt1-spill-rename')
    expect(afterSpillRename.tabs.find((t) => t.tabId === 'tab-spill-folder')?.title).toBe(
      'Spilled Folder Updated'
    )
    expect(readLayoutFallbackCounter('surface_index.routes_rebuild')).toBe(0)
    expect(readLayoutFallbackCounter('surface_index.full_shares_rebuild')).toBe(0)
    expect(readLayoutFallbackCounter('surface_index.whole_projection_fallback')).toBe(0)

    // Unchanged rewrite of a spilled entry on rt1 -> identical surfaces object and 0 fallbacks.
    rt1Load = reloadWorkspaces(
      rt1,
      rt1Load,
      rt1Session,
      new Set([spilledOnlyWs]),
      nameBasedLoadContext()
    )!.load
    expect(assertMatchesOracle('rt1-spill-noop-rewrite')).toBe(afterSpillRename)
    expect(readLayoutFallbackCounter('surface_index.routes_rebuild')).toBe(0)
    expect(readLayoutFallbackCounter('surface_index.full_shares_rebuild')).toBe(0)
    expect(readLayoutFallbackCounter('surface_index.whole_projection_fallback')).toBe(0)

    // Rewrite of shadowed duplicate spilled entry on rt2 -> identical surfaces object and 0 fallbacks.
    const rt2ShadowRename = applyCommandToSession(rt2, rt2Session, {
      type: 'renameTab',
      workspace: spilledFolderWs,
      tabId: 'tab-spill-folder',
      kind: 'custom',
      title: 'Shadowed Duplicate Title'
    })
    rt2Session = rt2ShadowRename.session!
    rt2Load = reloadWorkspaces(
      rt2,
      rt2Load,
      rt2Session,
      new Set(rt2ShadowRename.workspaces ?? []),
      nameBasedLoadContext()
    )!.load
    expect(assertMatchesOracle('rt2-shadowed-spill-rewrite')).toBe(afterSpillRename)
    expect(readLayoutFallbackCounter('surface_index.routes_rebuild')).toBe(0)
    expect(readLayoutFallbackCounter('surface_index.full_shares_rebuild')).toBe(0)
    expect(readLayoutFallbackCounter('surface_index.whole_projection_fallback')).toBe(0)

    // 4c. Adding a brand-new terminal tab to a spilled entry changes terminal topology -> safe rebuild matching oracle.
    const spillAdd = applyCommandToSession(rt1, rt1Session, {
      type: 'createTerminalTab',
      workspace: spilledOnlyWs,
      tabId: 'tab-spill-added',
      leafId: leaf(212)
    })
    rt1Session = spillAdd.session!
    rt1Load = reloadWorkspaces(
      rt1,
      rt1Load,
      rt1Session,
      new Set(spillAdd.workspaces ?? []),
      nameBasedLoadContext()
    )!.load
    const afterSpillAdd = assertMatchesOracle('rt1-spill-add-tab')
    expect(afterSpillAdd.tabs.some((t) => t.tabId === 'tab-spill-added')).toBe(true)
    expect(readLayoutFallbackCounter('surface_index.whole_projection_fallback')).toBe(0)

    // 5. Closing tab-l2-shadow locally unmasks rt1's spilled copy, then immediately resumes incremental mode (0 fallbacks on next rt2 update)!
    const localClose = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, localSession, {
      type: 'closeTabs',
      workspace: localWs2,
      tabIds: ['tab-l2-shadow']
    })
    localSession = localClose.session!
    localLoad = reloadWorkspaces(
      LOCAL_EXECUTION_HOST_ID,
      localLoad,
      localSession,
      new Set(localClose.workspaces ?? []),
      nameBasedLoadContext()
    )!.load
    const afterUnmask = assertMatchesOracle('spill-unmask')
    expect(afterUnmask.tabs.some((t) => t.tabId === 'tab-l2-shadow')).toBe(true)
    expect(readLayoutFallbackCounter('surface_index.whole_projection_fallback')).toBe(0)

    resetLayoutFallbackCounters()
    const rt2Rename = applyCommandToSession(rt2, rt2Session, {
      type: 'renameTab',
      workspace: rt2Ws1,
      tabId: 'tab-r2-1',
      kind: 'custom',
      title: 'RT2 Incremental After Unmask'
    })
    rt2Session = rt2Rename.session!
    rt2Load = reloadWorkspaces(
      rt2,
      rt2Load,
      rt2Session,
      new Set(rt2Rename.workspaces ?? []),
      nameBasedLoadContext()
    )!.load
    expect(assertMatchesOracle('rt2-after-unmask')).toBe(afterUnmask)
    expect(readLayoutFallbackCounter('surface_index.routes_rebuild')).toBe(0)
    expect(readLayoutFallbackCounter('surface_index.full_shares_rebuild')).toBe(0)
    expect(readLayoutFallbackCounter('surface_index.whole_projection_fallback')).toBe(0)
  })
})
