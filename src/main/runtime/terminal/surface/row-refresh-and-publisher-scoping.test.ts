import { describe, expect, it } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { WorkspaceLayoutStream, type LayoutOperationCommit } from './workspace-layout-stream'
import { TerminalSurfaceIndex } from './terminal-surface-index'
import { createMainRowExternalChangeReader, MainOwnedSessionRows } from './main-owned-session-rows'
import { MainSurfacePublisher } from './main-terminal-surface-publisher'
import { WorkspaceViewReports } from '../../view-facts/workspace-view-reports'
import { MobileSessionSnapshotsByWorktree } from '../../session-tabs/publication/mobile-session-snapshots-by-worktree'
import { NonMainSnapshotKeyCache } from '../../session-tabs/restoration/non-main-snapshot-keys'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  getDefaultSettings,
  getDefaultWorkspaceSession
} from '../../../../shared/orca-profiles/constants'
import { WORKTREE_ID } from '../layout/orca-runtime-layout-owner-start-fixture'

const TAB_A = '11111111-1111-4111-8111-111111111111'
const LEAF_A = '22222222-2222-4222-8222-222222222222'
const TAB_B = '33333333-3333-4333-8333-333333333333'
const LEAF_B = '44444444-4444-4444-8444-444444444444'

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

describe('row refresh, publisher, and non-main snapshot scoping', () => {
  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'MainOwnedSessionRows incremental refresh reacts to held-row writes, view reports, metadata writes, and live browser rows',
    () => {
      const WT_BROWSER = 'repo-local::/tmp/browser-wt'
      const BROWSER_TAB = '77777777-7777-4777-8777-777777777777'
      const stateListeners = new Set<(domains?: readonly string[]) => void>()
      const instanceIds = new Map<string, string>([[WORKTREE_ID, 'inst-1']])
      let liveBrowserTitle = 'Browser v1'

      const session: WorkspaceSessionState = {
        ...getDefaultWorkspaceSession(),
        tabsByWorktree: {
          [WORKTREE_ID]: [
            {
              id: TAB_A,
              worktreeId: WORKTREE_ID,
              title: 'Shell A',
              customTitle: null,
              color: null,
              ptyId: 'pty-a',
              sortOrder: 0,
              createdAt: 1
            },
            {
              id: TAB_B,
              worktreeId: WORKTREE_ID,
              title: 'Shell B',
              customTitle: null,
              color: null,
              ptyId: 'pty-b',
              sortOrder: 1,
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
        },
        browserTabsByWorktree: {
          [WT_BROWSER]: [
            {
              id: BROWSER_TAB,
              worktreeId: WT_BROWSER,
              title: 'Initial Browser',
              url: 'https://example.com',
              loading: false,
              faviconUrl: null,
              canGoBack: false,
              canGoForward: false,
              loadError: null,
              createdAt: 1
            }
          ]
        }
      }

      const defaultSettings = { ...getDefaultSettings('/tmp'), tabAutoGenerateTitle: false }
      const store = {
        getWorkspaceSession: () => session,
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
      const index = new TerminalSurfaceIndex({
        reads: () => stream,
        hostIds: () => [LOCAL_EXECUTION_HOST_ID],
        homeHostId: () => LOCAL_EXECUTION_HOST_ID,
        onStateWritten: (listener) => store.onStateWritten(listener),
        generatedTitlesEnabled: () => false,
        onChanged: () => {}
      })
      index.start()

      const heldRows = new MobileSessionSnapshotsByWorktree()
      const viewReports = new WorkspaceViewReports()
      // Establish window generation before seeding so the subsequent view report stays incremental (reset=false).
      viewReports.recordWindow(1, 'gen-1', {})
      const externalRowChanges = createMainRowExternalChangeReader({
        store: () => store,
        viewReports,
        heldRows,
        hasHostWindow: () => true,
        rendererGeneration: () => 'gen-1'
      })
      const rows = new MainOwnedSessionRows(index, {
        store: () => store,
        reads: () => stream,
        homeHostId: () => LOCAL_EXECUTION_HOST_ID,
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
        runtimePageIds: () => new Set(),
        livePage: () => ({ title: liveBrowserTitle, certificateFailure: null }),
        keepsRuntimePage: () => false,
        externalRowChanges
      })

      // Initial seed populates both workspaces; steady incremental refresh is a no-op.
      expect(rows.refresh(undefined, false)).toBe(true)
      expect(heldRows.get(WORKTREE_ID)?.worktreeInstanceId).toBe('inst-1')
      expect(heldRows.get(WT_BROWSER)?.tabs[0]?.title).toBe('Browser v1')
      expect(rows.refresh(undefined, true)).toBe(false)

      // External held-row write is detected on incremental refresh with no layout change.
      const original = heldRows.get(WORKTREE_ID)!
      heldRows.set(WORKTREE_ID, { ...original, tabs: [] })
      expect(rows.refresh(undefined, true)).toBe(true)
      expect(heldRows.get(WORKTREE_ID)?.tabs.length).toBe(2)

      // Scoped view-report change updates active tab on incremental refresh with no layout change.
      const activeGroupId = heldRows.get(WORKTREE_ID)!.activeGroupId!
      viewReports.recordWindow(1, 'gen-1', {
        [WORKTREE_ID]: { activeGroupId, activeTabByGroup: { [activeGroupId]: TAB_B } }
      })
      expect(rows.refresh(undefined, true)).toBe(true)
      expect(heldRows.get(WORKTREE_ID)?.activeTabId).toBe(`${TAB_B}::${LEAF_B}`)

      // Worktree metadata writes (worktreeMeta and worktreeIdentityAliases) update instanceId.
      instanceIds.set(WORKTREE_ID, 'inst-2')
      for (const listener of stateListeners) {
        listener(['worktreeMeta'])
      }
      expect(rows.refresh(undefined, true)).toBe(true)
      expect(heldRows.get(WORKTREE_ID)?.worktreeInstanceId).toBe('inst-2')

      instanceIds.set(WORKTREE_ID, 'inst-3')
      for (const listener of stateListeners) {
        listener(['worktreeIdentityAliases'])
      }
      expect(rows.refresh(undefined, true)).toBe(true)
      expect(heldRows.get(WORKTREE_ID)?.worktreeInstanceId).toBe('inst-3')

      // Browser-row workspace always re-checks live page title with no layout/view/held/meta change.
      liveBrowserTitle = 'Browser v2'
      expect(rows.refresh(undefined, true)).toBe(true)
      expect(heldRows.get(WT_BROWSER)?.tabs[0]?.title).toBe('Browser v2')
      index.stop()
    }
  )

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'NonMainSnapshotKeyCache updates when non-main keys are added, deleted, overflowed, or cleared under unchanged ownership',
    () => {
      const snapshots = new MobileSessionSnapshotsByWorktree()
      const owned = new Set(['main-1'])
      const cache = new NonMainSnapshotKeyCache()
      const snap = (worktree: string, version = 1): RuntimeMobileSessionTabsSnapshot => ({
        worktree,
        publicationEpoch: 'gen-1',
        snapshotVersion: version,
        activeGroupId: null,
        activeTabId: null,
        activeTabType: null,
        tabs: []
      })

      snapshots.set('main-1', snap('main-1'))
      snapshots.set('remote-1', snap('remote-1'))
      expect([...cache.keysOf(snapshots, owned)]).toEqual(['remote-1'])

      // Add a non-main key while `owned` reference stays identical.
      snapshots.set('remote-2', snap('remote-2'))
      expect([...cache.keysOf(snapshots, owned)].sort()).toEqual(['remote-1', 'remote-2'])
      expect(
        cache.collectUnretained(snapshots, owned, new Set(['remote-1']))?.map(([id]) => id)
      ).toEqual(['remote-2'])

      // Delete a non-main key while `owned` stays identical.
      snapshots.delete('remote-1')
      expect([...cache.keysOf(snapshots, owned)]).toEqual(['remote-2'])

      // Overflow the 16-batch change journal and verify full-scan fallback still tracks every key.
      for (let i = 0; i < 20; i++) {
        snapshots.set(`remote-batch-${i}`, snap(`remote-batch-${i}`))
      }
      const afterOverflow = cache.keysOf(snapshots, owned)
      expect(afterOverflow.has('remote-2')).toBe(true)
      expect(afterOverflow.has('remote-batch-19')).toBe(true)
      expect(afterOverflow.has('main-1')).toBe(false)

      // Clear resets cached non-main keys.
      snapshots.clear()
      snapshots.set('remote-after-clear', snap('remote-after-clear'))
      expect([...cache.keysOf(snapshots, owned)]).toEqual(['remote-after-clear'])
    }
  )

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'MainSurfacePublisher synchronously republishes when unbound or forceNext is pending, and forces scheduled republish when rows change',
    async () => {
      const stateListeners = new Set<(domains?: readonly string[]) => void>()
      const session: WorkspaceSessionState = {
        ...getDefaultWorkspaceSession(),
        tabsByWorktree: {
          [WORKTREE_ID]: [
            {
              id: TAB_A,
              worktreeId: WORKTREE_ID,
              title: 'Shell',
              customTitle: null,
              color: null,
              ptyId: 'pty-a',
              sortOrder: 0,
              createdAt: 1
            }
          ]
        },
        terminalLayoutsByTabId: {
          [TAB_A]: {
            root: { type: 'leaf', leafId: LEAF_A },
            activeLeafId: LEAF_A,
            expandedLeafId: null,
            ptyIdsByLeafId: { [LEAF_A]: 'pty-a' }
          }
        }
      }
      const defaultSettings = { ...getDefaultSettings('/tmp'), tabAutoGenerateTitle: false }
      const store = {
        getWorkspaceSession: () => session,
        getWorkspaceSessionHostIds: (): ExecutionHostId[] => [LOCAL_EXECUTION_HOST_ID],
        getSettings: () => defaultSettings,
        onStateWritten: (listener: (domains?: readonly string[]) => void) => {
          stateListeners.add(listener)
          return () => {
            stateListeners.delete(listener)
          }
        }
      }
      const commitListeners = new Set<(commit: LayoutOperationCommit) => void>()
      const stream = new WorkspaceLayoutStream({
        store: () => store,
        homeHostId: () => LOCAL_EXECUTION_HOST_ID,
        liveTitle: () => null,
        paneStartFact: () => null
      })
      const originalOnCommit = stream.onLayoutOperationCommitted.bind(stream)
      stream.onLayoutOperationCommitted = (listener) => {
        commitListeners.add(listener)
        const stop = originalOnCommit(listener)
        return () => {
          commitListeners.delete(listener)
          stop()
        }
      }

      const heldRows = new MobileSessionSnapshotsByWorktree()
      const viewReports = new WorkspaceViewReports()
      let leafBound = false
      let publishCount = 0
      const publisher = new MainSurfacePublisher({
        store: () => store,
        reads: () => stream,
        homeHostId: () => LOCAL_EXECUTION_HOST_ID,
        registered: (ptyId) =>
          ptyId === 'pty-a' ? { worktreeId: WORKTREE_ID, incarnationId: null } : null,
        exited: () => false,
        isLeafBoundToPty: () => leafBound,
        paneStartFact: () => null,
        readyGraphPublisher: () => 1,
        publish: (_windowId, graph) => {
          publishCount++
          publisher.withMainSurfaces(1, graph)
        },
        heldRows: () => heldRows,
        replaceHeldRows: (worktreeId, next) => {
          heldRows.set(worktreeId, next)
          return true
        },
        fenceRows: (snapshot) => snapshot,
        viewOf: (worktreeId) => viewReports.viewOf(worktreeId, true),
        publicationEpoch: () => 'gen-1',
        worktreeInstanceId: () => undefined,
        runtimePageIds: () => new Set(),
        livePage: () => ({ certificateFailure: null }),
        keepsRuntimePage: () => false,
        externalRowChanges: createMainRowExternalChangeReader({
          store: () => store,
          viewReports,
          heldRows,
          hasHostWindow: () => true,
          rendererGeneration: () => 'gen-1'
        })
      })

      publisher.withMainSurfaces(1, { tabs: [], leaves: [] })
      await flushMicrotasks()
      publishCount = 0

      // Unchanged surfaces still republishes synchronously when the pane is not yet bound in the graph.
      leafBound = false
      publisher.terminalRegistered('pty-a', WORKTREE_ID)
      expect(publishCount).toBe(1)

      // Already-bound pane with pending forceNext from terminalChanged still republishes synchronously.
      leafBound = true
      publisher.terminalChanged([WORKTREE_ID])
      publisher.terminalRegistered('pty-a', WORKTREE_ID)
      expect(publishCount).toBe(2)
      await flushMicrotasks()

      // Scheduled microtask with force=false and unchanged surfaces still republishes when rows changed.
      publishCount = 0
      const currentHeld = heldRows.get(WORKTREE_ID)!
      heldRows.set(WORKTREE_ID, { ...currentHeld, tabs: [] })
      for (const listener of commitListeners) {
        listener({ hostIds: [LOCAL_EXECUTION_HOST_ID] })
      }
      await flushMicrotasks()
      expect(publishCount).toBe(1)
    }
  )
})
