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
import { TerminalSurfaceIndex } from './terminal-surface-index'
import { projectWholePartitionSurfaces } from './terminal-surface-whole-projection'
import { WorkspaceSurfaceCache } from './terminal-surface-workspaces'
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

describe('main surfaces when only the whole projection is exact', () => {
  it('drop the shares kept per workspace, so none outlives its workspace', () => {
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

    // When the server partition holds a local tab not held locally, only the whole projection is exact.
    expect(cache.shares(hostIds, [null, load], routes, false)).toBeNull()
    expect(cache.shares(hostIds, [load, null], routes, false)![0]).not.toBe(first[0])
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
})
