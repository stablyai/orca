// Invariant + full-recompute oracle tests for incremental single-worktree additions, deletions,
// twin-repo listing diffs, and scoped metadata/repo writes without full layout rebuilds.

import { describe, expect, it } from 'vitest'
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
  diffStringSets
} from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { createLayoutFallbackDeltaReader } from '../../../../shared/workspace-layout/layout-fallback-counters'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { RepoUpdatePersistenceOperations } from '../../../persistence/tracking-repos/repo-update-operations'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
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

const SSH_HOST = 'ssh:dev-box' as ExecutionHostId

function seedSession(count: number): WorkspaceSessionState {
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
    const ws = key(i)
    addTerminal(session, ws, `tab-${i}`, [leaf(i * 2 + 1)], { groupId: `grp-${i}` })
    session.activeTabIdByWorktree![ws] = `tab-${i}`
    session.activeGroupIdByWorktree![ws] = `grp-${i}`
    session.activeTabTypeByWorktree![ws] = 'terminal'
  }
  return session
}

function verifySurfaceParity(
  label: string,
  actual: ReturnType<TerminalSurfaceIndex['surfaces']>,
  session: WorkspaceSessionState,
  homeHostId: (wsKey: string) => ExecutionHostId | null
): void {
  const fullLoaded = loadWorkspaceLayoutWithoutReport(
    LOCAL_EXECUTION_HOST_ID,
    session,
    nameBasedLoadContext()
  )
  const fresh = new TerminalSurfaceIndex({
    reads: () => ({
      readPartition: () => fullLoaded,
      onLayoutOperationCommitted: () => () => {}
    }),
    hostIds: () => [LOCAL_EXECUTION_HOST_ID],
    homeHostId,
    savedSession: () => session,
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
  it('handles single-worktree additions, deletions, twin re-routes, and scoped meta writes with zero full rebuilds', async () => {
    let session = seedSession(80)
    const writeListeners = new Set<
      (hostId: ExecutionHostId, workspaces?: ReadonlySet<string>) => void
    >()
    const stateListeners = new Set<
      (domains?: readonly string[], options?: StateWriteOptions) => void
    >()
    const metaListeners = new Set<WorktreeMetaWriteListener>()
    const repos: { id: string; executionHostId: ExecutionHostId }[] = [
      { id: 'repo-1', executionHostId: LOCAL_EXECUTION_HOST_ID },
      { id: 'repo-1', executionHostId: SSH_HOST }
    ]
    const store = {
      getRepos: () => repos,
      getWorkspaceSession: () => session,
      getWorkspaceSessionHostIds: (): ExecutionHostId[] => [LOCAL_EXECUTION_HOST_ID],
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

    let cachedWorktrees: CachedWorktreeHost[] = Array.from({ length: 80 }, (_, i) => ({
      id: key(i),
      hostId: LOCAL_EXECUTION_HOST_ID
    }))
    const rehomedOffLocal = new Set<string>()
    const homeHostId = (wsKey: string): ExecutionHostId | null =>
      rehomedOffLocal.has(wsKey) ? SSH_HOST : LOCAL_EXECUTION_HOST_ID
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
      hostIds: () => [LOCAL_EXECUTION_HOST_ID],
      homeHostId,
      routeListingToken,
      savedSession: () => session,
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
        heldRows.set(worktreeId, next as RuntimeMobileSessionTabsSnapshot)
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

    // Seed initial state, then clear cold-boot fallback counters.
    const initialSurfaces = index.surfaces()
    rows.refresh()
    const readFallbacks = createLayoutFallbackDeltaReader()

    // 1. Add a brand-new worktree (tail append + new metadata row + twin listing update + scoped invalidateRouting).
    const addedKey = key(80)
    instanceIds.set(addedKey, 'inst-80')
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
      instanceId: 'inst-80'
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
    const addResult = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, session, {
      type: 'createTerminalTab',
      workspace: addedKey,
      tabId: 'tab-80',
      leafId: leaf(801)
    })
    session = addResult.session!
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
      'tab-80'
    ])
    expect(heldRows.get(addedKey)?.worktreeInstanceId).toBe('inst-80')
    verifySurfaceParity('after-add', afterAdd, session, homeHostId)
    readFallbacks()

    // 2. Remove the added worktree (partition delete + twin listing prune + removedWorktreeMetaIds).
    session = removeWorkspaceSessionOwner(session, addedKey)!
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
    expect(surfaceDeltaBetween(afterAdd, afterRemove)?.removedTabs.map((t) => t.tabId)).toEqual([
      'tab-80'
    ])
    expect(heldRows.get(addedKey)?.tabs ?? []).toEqual([])
    verifySurfaceParity('after-remove', afterRemove, session, homeHostId)
    readFallbacks()

    // 3. Re-home an existing twin worktree off local via listing token diff (no partition write).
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
    verifySurfaceParity('after-rehome', afterRehome, session, homeHostId)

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
