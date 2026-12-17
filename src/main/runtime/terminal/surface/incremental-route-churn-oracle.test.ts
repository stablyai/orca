// Invariant + full-recompute oracle tests for incremental single-worktree additions, deletions,
// multi-partition slot insertion, mixed replace+add, twin-repo listing diffs, and scoped metadata/repo writes.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  getDefaultSettings,
  getDefaultWorkspaceSession
} from '../../../../shared/orca-profiles/constants'
import {
  diffJsonValues,
  diffStringSets,
  LAYOUT_CACHE_ORACLE_ENV
} from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { createLayoutFallbackDeltaReader } from '../../../../shared/workspace-layout/layout-fallback-counters'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { invalidateCachedSessionRefs } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { RepoUpdatePersistenceOperations } from '../../../persistence/tracking-repos/repo-update-operations'
import type {
  StateWriteOptions,
  WorktreeMetaWriteListener
} from '../../../persistence/loading-store/profile-writing/write-scheduling'
import { WORKTREE_METADATA_DOMAINS } from '../../../persistence/profile-save-domains'
import { removeWorkspaceSessionOwner } from '../../../persistence/restoring-sessions/session-owner-removal'
import {
  addTerminal,
  key,
  leaf
} from '../../../persistence/terminal-topology/pane-admission/pane-admission-slice.test-fixture'
import { applyCommandToSession } from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import { MobileSessionSnapshotsByWorktree } from '../../session-tabs/publication/mobile-session-snapshots-by-worktree'
import { WorkspaceViewReports } from '../../view-facts/workspace-view-reports'
import {
  diffTwinRouteListingTokens,
  twinRepoRouteListingToken,
  type CachedWorktreeHost
} from '../../workspaces/session-hosts/twin-repo-session-host'
import { createMainRowExternalChangeReader, MainOwnedSessionRows } from './main-owned-session-rows'
import { surfaceDeltaBetween } from './terminal-surface-splice'
import { TerminalSurfaceIndex } from './terminal-surface-index'
import { WorkspaceLayoutStream } from './workspace-layout-stream'

beforeEach(() => {
  vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
  // The session refs cache is process-wide and keyed by partition id. In a shared worker an earlier
  // file can leave a 'local' slot behind, and this file's first sliced read would then count a
  // session_refs_cache.full_scan inside the zero-fallback window. Start every test cold.
  invalidateCachedSessionRefs()
})
afterEach(() => {
  vi.unstubAllEnvs()
})

const SSH_HOST: ExecutionHostId = 'ssh:dev-box'
const sshKey = (n: number): string => `repo-ssh::/remote/w${n}`

function seedSession(
  count: number,
  makeKey: (i: number) => string,
  tabPrefix: string,
  leafOffset: number
): WorkspaceSessionState {
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: {},
    tabGroups: {},
    tabGroupLayouts: {},
    activeTabIdByWorktree: {},
    activeGroupIdByWorktree: {},
    activeTabTypeByWorktree: {}
  }
  for (let i = 0; i < count; i++) {
    const ws = makeKey(i)
    addTerminal(session, ws, `${tabPrefix}-${i}`, [leaf(leafOffset + i * 2 + 1)], {
      groupId: `${tabPrefix}-grp-${i}`
    })
    session.activeTabIdByWorktree![ws] = `${tabPrefix}-${i}`
    session.activeGroupIdByWorktree![ws] = `${tabPrefix}-grp-${i}`
    session.activeTabTypeByWorktree![ws] = 'terminal'
  }
  return session
}

function verifyMultiPartitionParity(
  label: string,
  actual: ReturnType<TerminalSurfaceIndex['surfaces']>,
  hostIds: readonly ExecutionHostId[],
  sessions: ReadonlyMap<WorkspaceSessionPartitionId, WorkspaceSessionState>,
  homeHostId: (wsKey: string) => ExecutionHostId | null
): void {
  const loadedByHost = new Map<
    WorkspaceSessionPartitionId,
    ReturnType<typeof loadWorkspaceLayoutWithoutReport>
  >(
    hostIds.map((hostId) => [
      hostId,
      loadWorkspaceLayoutWithoutReport(hostId, sessions.get(hostId)!, nameBasedLoadContext())
    ])
  )
  const fresh = new TerminalSurfaceIndex({
    reads: () => ({
      readPartition: (hostId) => loadedByHost.get(hostId) ?? null,
      onLayoutOperationCommitted: () => () => {}
    }),
    hostIds: () => hostIds,
    homeHostId,
    savedSession: (hostId) => sessions.get(hostId) ?? null,
    generatedTitlesEnabled: () => false,
    onChanged: () => {}
  }).surfaces()
  expect(diffStringSets(`${label}.worktreeIds`, actual.worktreeIds, fresh.worktreeIds)).toBeNull()
  expect(diffJsonValues(`${label}.tabs`, actual.tabs, fresh.tabs)).toEqual([])
  expect(diffJsonValues(`${label}.leaves`, actual.leaves, fresh.leaves)).toEqual([])
  expect(
    diffJsonValues(
      `${label}.paneFacts`,
      Object.fromEntries(actual.paneFacts),
      Object.fromEntries(fresh.paneFacts)
    )
  ).toEqual([])
}

describe('incremental route churn and full-recompute oracle', () => {
  it('handles multi-partition additions, mixed replace+add, deletions, twin re-routes, and scoped meta writes with zero full rebuilds', async () => {
    const hostIds: ExecutionHostId[] = [LOCAL_EXECUTION_HOST_ID, SSH_HOST]
    const sessions = new Map<WorkspaceSessionPartitionId, WorkspaceSessionState>([
      [LOCAL_EXECUTION_HOST_ID, seedSession(60, key, 'tab', 0)],
      [SSH_HOST, seedSession(20, sshKey, 'ssh-tab', 10_000)]
    ])
    // Add one browser tab so browserHydrationOf exercises the unmaterialized hydration oracle.
    const localSeed = sessions.get(LOCAL_EXECUTION_HOST_ID)!
    localSeed.browserTabsByWorktree = {
      [key(0)]: [
        {
          id: 'br-0',
          worktreeId: key(0),
          url: 'https://example.com',
          title: 'Example',
          loading: false,
          faviconUrl: null,
          canGoBack: false,
          canGoForward: false,
          loadError: null,
          createdAt: 1
        }
      ]
    }
    const writeListeners = new Set<
      (hostId: ExecutionHostId, workspaces?: ReadonlySet<string>) => void
    >()
    const stateListeners = new Set<
      (domains?: readonly string[], options?: StateWriteOptions) => void
    >()
    const metaListeners = new Set<WorktreeMetaWriteListener>()
    const repos: { id: string; executionHostId: ExecutionHostId }[] = [
      { id: 'repo-1', executionHostId: LOCAL_EXECUTION_HOST_ID },
      { id: 'repo-1', executionHostId: SSH_HOST },
      { id: 'repo-ssh', executionHostId: SSH_HOST }
    ]
    const store = {
      getRepos: () => repos,
      getWorkspaceSession: (hostId?: ExecutionHostId | null) =>
        sessions.get(hostId ?? LOCAL_EXECUTION_HOST_ID) ?? sessions.get(LOCAL_EXECUTION_HOST_ID)!,
      getWorkspaceSessionHostIds: (): ExecutionHostId[] => hostIds,
      getSettings: () => ({ ...getDefaultSettings('/tmp'), tabAutoGenerateTitle: false }),
      onWorkspaceSessionWritten: (
        listener: (hostId: ExecutionHostId, workspaces?: ReadonlySet<string>) => void
      ) => {
        writeListeners.add(listener)
        return () => {
          writeListeners.delete(listener)
        }
      },
      onStateWritten: (
        listener: (domains?: readonly string[], options?: StateWriteOptions) => void
      ) => {
        stateListeners.add(listener)
        return () => {
          stateListeners.delete(listener)
        }
      },
      onWorktreeMetaWritten: (listener: WorktreeMetaWriteListener) => {
        metaListeners.add(listener)
        return () => {
          metaListeners.delete(listener)
        }
      }
    }

    let cachedWorktrees: CachedWorktreeHost[] = Array.from({ length: 60 }, (_, i) => ({
      id: key(i),
      hostId: LOCAL_EXECUTION_HOST_ID
    }))
    const rehomedOffLocal = new Set<string>()
    const homeHostId = (wsKey: string): ExecutionHostId | null =>
      wsKey.startsWith('repo-ssh::') || rehomedOffLocal.has(wsKey)
        ? SSH_HOST
        : LOCAL_EXECUTION_HOST_ID
    const routeListingToken = () => twinRepoRouteListingToken(store, cachedWorktrees)

    const stream = new WorkspaceLayoutStream({
      store: () => store,
      homeHostId,
      routeListingToken,
      liveTitle: () => null,
      paneStartFact: () => null
    })
    const sub = stream.subscribe(() => {})
    const index = new TerminalSurfaceIndex({
      reads: () => stream,
      hostIds: () => hostIds,
      homeHostId,
      routeListingToken,
      savedSession: (hostId) => sessions.get(hostId) ?? null,
      onStateWritten: (listener) => store.onStateWritten(listener),
      generatedTitlesEnabled: () => false,
      onChanged: () => {}
    })
    index.start()

    const heldRows = new MobileSessionSnapshotsByWorktree()
    const viewReports = new WorkspaceViewReports()
    viewReports.recordWindow(1, 'gen-1', {})
    const instanceIds = new Map<string, string>()
    const rows = new MainOwnedSessionRows(index, {
      store: () => store,
      reads: () => stream,
      homeHostId,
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
      fenceRows: (snapshot) => snapshot,
      viewOf: (worktreeId) => viewReports.viewOf(worktreeId, true),
      publicationEpoch: () => 'gen-1',
      worktreeInstanceId: (worktreeId) => instanceIds.get(worktreeId),
      keepsRuntimePage: () => false,
      runtimePageIds: () => new Set(),
      livePage: () => ({ certificateFailure: null }),
      externalRowChanges: createMainRowExternalChangeReader({
        store: () => store,
        viewReports,
        heldRows,
        hasHostWindow: () => true,
        rendererGeneration: () => 'gen-1'
      })
    })

    // Seed initial state across both partitions, then clear cold-boot fallback counters.
    const initialSurfaces = index.surfaces()
    rows.refresh()
    const readFallbacks = createLayoutFallbackDeltaReader()

    // 1. Add a brand-new local worktree (inserts at partition 0's end, BEFORE partition 1's 20 SSH workspaces).
    const addedKey = key(60)
    instanceIds.set(addedKey, 'inst-60')
    for (const listener of stateListeners) {
      listener(WORKTREE_METADATA_DOMAINS, { notifiesWorktreeMetaListeners: true })
    }
    const addedMeta: WorktreeMeta = {
      displayName: '',
      comment: '',
      linkedIssue: null,
      linkedLinearIssue: null,
      linkedPR: null,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      isArchived: false,
      lastActivityAt: 0,
      instanceId: 'inst-60'
    }
    for (const listener of metaListeners) {
      listener({
        worktreeId: addedKey,
        hostId: LOCAL_EXECUTION_HOST_ID,
        previous: undefined,
        next: addedMeta
      })
    }
    const prevToken = routeListingToken()
    cachedWorktrees = [...cachedWorktrees, { id: addedKey, hostId: LOCAL_EXECUTION_HOST_ID }]
    expect([...(diffTwinRouteListingTokens(prevToken, routeListingToken()) ?? [])]).toEqual([
      addedKey
    ])
    const addResult = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      sessions.get(LOCAL_EXECUTION_HOST_ID)!,
      {
        type: 'createTerminalTab',
        workspace: addedKey,
        tabId: 'tab-60',
        leafId: leaf(601)
      }
    )
    sessions.set(LOCAL_EXECUTION_HOST_ID, addResult.session!)
    for (const listener of writeListeners) {
      listener(LOCAL_EXECUTION_HOST_ID, addResult.workspaces)
    }
    index.invalidateRouting([addedKey])
    stream.invalidateRoutes([addedKey])
    await stream.replyAfterCommit(async () => ({}))
    const afterAdd = index.surfaces()
    rows.refresh(undefined, true)

    expect(readFallbacks()).toBeNull()
    expect(surfaceDeltaBetween(initialSurfaces, afterAdd)?.addedTabs.map((t) => t.tabId)).toEqual([
      'tab-60'
    ])
    expect(heldRows.get(addedKey)?.worktreeInstanceId).toBe('inst-60')
    verifyMultiPartitionParity('after-local-add', afterAdd, hostIds, sessions, homeHostId)
    readFallbacks()

    // 2. Single write on the SECOND (SSH) partition that modifies an existing workspace AND tail-appends
    //    two new workspaces (reported in reverse order), covering partitionEndSlot for partition 1,
    //    pendingAdditions sorting, and the mixed replace+add path in buildNextAssembledShares.
    const sshModKey = sshKey(5)
    const sshAdd1 = sshKey(20)
    const sshAdd2 = sshKey(21)
    let nextSsh = applyCommandToSession(SSH_HOST, sessions.get(SSH_HOST)!, {
      type: 'renameTab',
      workspace: sshModKey,
      tabId: 'ssh-tab-5',
      kind: 'custom',
      title: 'Renamed SSH'
    }).session!
    nextSsh = applyCommandToSession(SSH_HOST, nextSsh, {
      type: 'createTerminalTab',
      workspace: sshAdd1,
      tabId: 'ssh-tab-20',
      leafId: leaf(20_001)
    }).session!
    nextSsh = applyCommandToSession(SSH_HOST, nextSsh, {
      type: 'createTerminalTab',
      workspace: sshAdd2,
      tabId: 'ssh-tab-21',
      leafId: leaf(20_002)
    }).session!
    sessions.set(SSH_HOST, nextSsh)
    for (const listener of writeListeners) {
      listener(SSH_HOST, new Set([sshAdd2, sshModKey, sshAdd1]))
    }
    index.invalidateRouting([sshAdd2, sshModKey, sshAdd1])
    stream.invalidateRoutes([sshAdd2, sshModKey, sshAdd1])
    await stream.replyAfterCommit(async () => ({}))
    const afterSshMixed = index.surfaces()
    rows.refresh(undefined, true)

    expect(readFallbacks()).toBeNull()
    const mixedDelta = surfaceDeltaBetween(afterAdd, afterSshMixed)
    expect(mixedDelta?.removedTabs.map((t) => t.tabId)).toEqual(['ssh-tab-5'])
    expect(mixedDelta?.addedTabs.map((t) => t.tabId)).toEqual([
      'ssh-tab-5',
      'ssh-tab-20',
      'ssh-tab-21'
    ])
    verifyMultiPartitionParity('after-ssh-mixed', afterSshMixed, hostIds, sessions, homeHostId)
    readFallbacks()

    // 3. Remove the added local worktree (partition delete + twin listing prune + removedWorktreeMetaIds).
    sessions.set(
      LOCAL_EXECUTION_HOST_ID,
      removeWorkspaceSessionOwner(sessions.get(LOCAL_EXECUTION_HOST_ID)!, addedKey)!
    )
    cachedWorktrees = cachedWorktrees.filter((w) => w.id !== addedKey)
    for (const listener of writeListeners) {
      listener(LOCAL_EXECUTION_HOST_ID, new Set([addedKey]))
    }
    for (const listener of stateListeners) {
      listener(WORKTREE_METADATA_DOMAINS, { removedWorktreeMetaIds: new Set([addedKey]) })
    }
    index.invalidateRouting([addedKey])
    stream.invalidateRoutes([addedKey])
    await stream.replyAfterCommit(async () => ({}))
    const afterRemove = index.surfaces()
    rows.refresh(undefined, true)

    expect(readFallbacks()).toBeNull()
    expect(
      surfaceDeltaBetween(afterSshMixed, afterRemove)?.removedTabs.map((t) => t.tabId)
    ).toEqual(['tab-60'])
    expect(heldRows.get(addedKey)?.tabs ?? []).toEqual([])
    verifyMultiPartitionParity('after-remove', afterRemove, hostIds, sessions, homeHostId)
    readFallbacks()

    // 4. Re-home an existing twin worktree off local via listing token diff (no partition write).
    const rehomedKey = key(10)
    rehomedOffLocal.add(rehomedKey)
    cachedWorktrees = cachedWorktrees.map((w) =>
      w.id === rehomedKey ? { ...w, hostId: SSH_HOST } : w
    )
    index.invalidateRouting([rehomedKey])
    stream.invalidateRoutes([rehomedKey])
    await stream.replyAfterCommit(async () => ({}))
    const afterRehome = index.surfaces()
    rows.refresh(undefined, true)

    expect(readFallbacks()).toBeNull()
    expect(afterRehome.worktreeIds.has(rehomedKey)).toBe(false)
    expect(heldRows.get(rehomedKey)?.tabs ?? []).toEqual([])
    verifyMultiPartitionParity('after-rehome', afterRehome, hostIds, sessions, homeHostId)

    // 5. Trigger a partial write on key(0) (which holds a browser tab) while a window subscriber is attached,
    //    exercising readProjectedPartitionBrowserHydration + its oracle before index.surfaces() materializes `loaded`.
    const winEvents: unknown[] = []
    const winSub = stream.subscribeForWindow({
      windowKey: 'win-1',
      shareOf: () => ({ kind: 'all' }),
      onEvent: (event) => {
        winEvents.push(event)
      }
    })
    const renamed0 = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      sessions.get(LOCAL_EXECUTION_HOST_ID)!,
      {
        type: 'renameTab',
        workspace: key(0),
        tabId: 'tab-0',
        kind: 'custom',
        title: 'With Browser'
      }
    )
    sessions.set(LOCAL_EXECUTION_HOST_ID, renamed0.session!)
    for (const listener of writeListeners) {
      listener(LOCAL_EXECUTION_HOST_ID, renamed0.workspaces)
    }
    await stream.replyAfterCommit(async () => ({}))
    expect(winEvents.length).toBeGreaterThan(0)
    winSub.unsubscribe()

    index.stop()
    sub.unsubscribe()
  })

  it('marks non-routing repo metadata updates as preservesRoutingCatalog and clears the hint on host changes', () => {
    const savedOptions: ({ preservesRoutingCatalog?: boolean } | undefined)[] = []
    const ops = new RepoUpdatePersistenceOperations({
      state: {
        repos: [
          {
            id: 'repo-1',
            path: '/tmp/repo-1',
            displayName: 'Repo 1',
            badgeColor: '#000',
            addedAt: 1,
            executionHostId: LOCAL_EXECUTION_HOST_ID
          }
        ],
        projectGroups: [],
        worktreeMeta: {}
      },
      bumpLocalWorktreeScanGeneration: () => {},
      syncProjectHostSetupCompatibilityState: () => {},
      scheduleSave: (options) => {
        savedOptions.push(options)
      },
      hydrateRepo: (repo) => repo
    })

    ops.updateRepo(
      { id: 'repo-1', executionHostId: LOCAL_EXECUTION_HOST_ID },
      { displayName: 'Renamed Repo' }
    )
    ops.updateRepo(
      { id: 'repo-1', executionHostId: LOCAL_EXECUTION_HOST_ID },
      { executionHostId: SSH_HOST }
    )

    expect(savedOptions).toEqual([{ preservesRoutingCatalog: true }, undefined])
  })
})
