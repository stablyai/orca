import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { WorkspaceLayoutStream } from './workspace-layout-stream'
import { createMainRowExternalChangeReader } from './main-owned-session-rows'
import { MainSurfacePublisher } from './main-terminal-surface-publisher'
import { WorkspaceViewReports } from '../../view-facts/workspace-view-reports'
import { MobileSessionSnapshotsByWorktree } from '../../session-tabs/publication/mobile-session-snapshots-by-worktree'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  getDefaultSettings,
  getDefaultWorkspaceSession
} from '../../../../shared/orca-profiles/constants'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../layout/orca-runtime-layout-owner-start-fixture'
import { registerBoundPty } from '../layout/bind-first-pane.test-fixture'

beforeEach(() => {
  vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
})
afterEach(() => {
  vi.unstubAllEnvs()
})

const WT_A = 'repo-local::/tmp/wt-a'
const WT_B = 'repo-local::/tmp/wt-b'
const TAB_A = '11111111-1111-4111-8111-111111111111'
const LEAF_A = '22222222-2222-4222-8222-222222222222'
const TAB_B = '33333333-3333-4333-8333-333333333333'
const LEAF_B = '44444444-4444-4444-8444-444444444444'

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function makeSession(titles: { a: string; b: string }): WorkspaceSessionState {
  return {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {
      [WT_A]: [
        {
          id: TAB_A,
          worktreeId: WT_A,
          title: titles.a,
          customTitle: null,
          color: null,
          ptyId: 'pty-a',
          sortOrder: 0,
          createdAt: 1
        }
      ],
      [WT_B]: [
        {
          id: TAB_B,
          worktreeId: WT_B,
          title: titles.b,
          customTitle: null,
          color: null,
          ptyId: 'pty-b',
          sortOrder: 0,
          createdAt: 2
        }
      ]
    },
    terminalLayoutsByTabId: {
      [TAB_A]: {
        root: { type: 'leaf', leafId: LEAF_A },
        activeLeafId: LEAF_A,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF_A]: 'pty-a' }
      },
      [TAB_B]: {
        root: { type: 'leaf', leafId: LEAF_B },
        activeLeafId: LEAF_B,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF_B]: 'pty-b' }
      }
    }
  }
}

describe('graph-install row refresh coalescing and incremental invalidation', () => {
  it('coalesces pending refreshes into graph installation and skips unchanged workspaces after initial build', async () => {
    const stateListeners = new Set<(domains?: readonly string[]) => void>()
    let currentSession = makeSession({ a: 'Shell A', b: 'Shell B' })
    const defaultSettings = { ...getDefaultSettings('/tmp'), tabAutoGenerateTitle: false }
    const store = {
      getWorkspaceSession: () => currentSession,
      getWorkspaceSessionHostIds: (): ExecutionHostId[] => [LOCAL_EXECUTION_HOST_ID],
      getSettings: () => defaultSettings,
      onStateWritten: (listener: (domains?: readonly string[]) => void) => {
        stateListeners.add(listener)
        return () => {
          stateListeners.delete(listener)
        }
      }
    }
    const stream = new WorkspaceLayoutStream({
      store: () => store,
      homeHostId: () => LOCAL_EXECUTION_HOST_ID,
      liveTitle: () => null,
      paneStartFact: () => null
    })
    const heldRows = new MobileSessionSnapshotsByWorktree()
    const viewReports = new WorkspaceViewReports()
    let epoch = 'gen-1'
    let publishCount = 0
    const refreshedWorktrees: string[] = []
    const originalLastSessionTabsOf = Object.getOwnPropertyDescriptor(
      WorkspaceLayoutStream.prototype,
      'readPartition'
    )
    expect(originalLastSessionTabsOf).toBeDefined()

    const publisher = new MainSurfacePublisher({
      store: () => store,
      reads: () => stream,
      homeHostId: () => LOCAL_EXECUTION_HOST_ID,
      registered: () => null,
      exited: () => false,
      paneStartFact: () => null,
      readyGraphPublisher: () => 1,
      publish: (_windowId, graph) => {
        publishCount++
        publisher.withMainSurfaces(1, graph, true, { coalesceRows: true })
      },
      heldRows: () => heldRows,
      replaceHeldRows: (worktreeId, next) => {
        refreshedWorktrees.push(worktreeId)
        heldRows.set(worktreeId, next)
        return true
      },
      fenceRows: (snapshot) => snapshot,
      viewOf: (worktreeId) => viewReports.viewOf(worktreeId, true),
      publicationEpoch: () => epoch,
      worktreeInstanceId: () => undefined,
      runtimePageIds: () => new Set(),
      livePage: () => ({ certificateFailure: null }),
      keepsRuntimePage: () => false,
      externalRowChanges: createMainRowExternalChangeReader({
        store: () => store,
        viewReports,
        heldRows,
        hasHostWindow: () => true,
        rendererGeneration: () => epoch
      })
    })

    // First install with coalesceRows: true does not schedule an extra microtask full rebuild.
    publisher.withMainSurfaces(1, { tabs: [], leaves: [] }, false, { coalesceRows: true })
    publisher.refreshOwnedRowsForGraphInstall({ scope: 'all' })
    expect(refreshedWorktrees).toEqual([WT_A, WT_B])
    refreshedWorktrees.length = 0
    await flushMicrotasks()
    expect(publishCount).toBe(0)
    expect(refreshedWorktrees).toEqual([])

    // Queue a pending terminalChanged(WT_A) refresh before graph install; graph install consumes it so the microtask does not re-row WT_A.
    currentSession = makeSession({ a: 'Shell A2', b: 'Shell B' })
    publisher.terminalChanged([WT_A])
    publisher.withMainSurfaces(1, { tabs: [], leaves: [] }, false, { coalesceRows: true })
    publisher.refreshOwnedRowsForGraphInstall({ scope: [] })
    expect(refreshedWorktrees).toEqual([WT_A])
    expect(heldRows.get(WT_A)?.tabs[0]?.title).toBe('Shell A2')
    refreshedWorktrees.length = 0
    await flushMicrotasks()
    expect(refreshedWorktrees).toEqual([])

    // Subsequent scope: 'all' install with unchanged epoch/inputs does not rewrite any workspace.
    publisher.refreshOwnedRowsForGraphInstall({ scope: 'all' })
    expect(refreshedWorktrees).toEqual([])

    // Epoch change invalidates the changedOnly skip and restamps every owned workspace.
    epoch = 'gen-2'
    publisher.refreshOwnedRowsForGraphInstall({ scope: 'all' })
    expect(refreshedWorktrees).toEqual([WT_A, WT_B])
    expect(heldRows.get(WT_A)?.publicationEpoch).toBe('gen-2')
    expect(heldRows.get(WT_B)?.publicationEpoch).toBe('gen-2')
  })

  it('defers full row seeding when a secondary window syncs before the primary window, then seeds once under primary epoch', async () => {
    const WORKTREE_B = 'repo-1::/workspace-b'
    const { runtime, store, session } = setupLayoutOwnerRuntime()
    registerBoundPty(runtime, 'pty-a', WORKTREE_ID, null, {
      tabId: TAB_A,
      leafId: LEAF_A
    })
    const current = session()
    store.setWorkspaceSession({
      ...current,
      tabsByWorktree: {
        ...current.tabsByWorktree,
        [WORKTREE_B]: [
          {
            id: TAB_B,
            worktreeId: WORKTREE_B,
            title: 'Popout Shell',
            customTitle: null,
            color: null,
            ptyId: 'pty-b',
            sortOrder: 0,
            createdAt: 2
          }
        ]
      },
      terminalLayoutsByTabId: {
        ...current.terminalLayoutsByTabId,
        [TAB_B]: {
          root: { type: 'leaf', leafId: LEAF_B },
          activeLeafId: LEAF_B,
          expandedLeafId: null,
          ptyIdsByLeafId: { [LEAF_B]: 'pty-b' }
        }
      }
    })

    // Primary window 1 attaches first, secondary popout window 2 syncs first.
    runtime.attachWindow(1)
    runtime.attachWindow(2)
    await runtime.syncWindowGraph(2, {
      tabs: [],
      leaves: [],
      mobileSessionTabs: [],
      rendererGeneration: 'gen-popout',
      viewByWorkspace: {
        [WORKTREE_B]: { activeGroupId: null, activeTabByGroup: {} }
      }
    })
    await flushMicrotasks()

    // Only the popout's workspace was materialized; primary's unrelated workspace waits for primary sync.
    const popoutRowsBefore = await runtime.listMobileSessionTabs(`id:${WORKTREE_B}`)
    expect(popoutRowsBefore.tabs.map((row) => row.id)).toContain(`${TAB_B}::${LEAF_B}`)
    expect(popoutRowsBefore.publicationEpoch).toMatch(/^headless:/)

    // A layout write in the popout before primary sync refreshes only the popout's workspace, not unseeded primary workspaces.
    store.setWorkspaceSession({
      ...session(),
      tabsByWorktree: {
        ...session().tabsByWorktree,
        [WORKTREE_B]: [
          {
            ...session().tabsByWorktree[WORKTREE_B]![0]!,
            title: 'Popout Shell Renamed'
          }
        ]
      }
    })
    await flushMicrotasks()
    const popoutRenamed = await runtime.listMobileSessionTabs(`id:${WORKTREE_B}`)
    expect(popoutRenamed.tabs[0]?.title).toBe('Popout Shell Renamed')

    // Primary window 1 syncs: seeds all owned workspaces under gen-primary and restamps popout's workspace.
    await runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      mobileSessionTabs: [],
      rendererGeneration: 'gen-primary',
      viewByWorkspace: {}
    })
    const primaryRows = await runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)
    const popoutRowsAfter = await runtime.listMobileSessionTabs(`id:${WORKTREE_B}`)
    expect(primaryRows.tabs.map((row) => row.id)).toContain(`${TAB_A}::${LEAF_A}`)
    expect(primaryRows.publicationEpoch).toBe('gen-primary')
    expect(popoutRowsAfter.publicationEpoch).toBe('gen-primary')
  })
})
