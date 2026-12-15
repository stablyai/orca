import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
import type {
  PublishedPane,
  PublishedWorkspaceLayout
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type {
  PublishedPaneBinding,
  WorkspaceLayoutRecordChanges
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { WorkspaceLayoutChangeFrame } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { TerminalPaneLayoutNode } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { collectTabPtyIds } from '@/components/terminal/tab-lifecycle/terminal-close-ptys'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { holdDrawnTabs } from '../intents/layout-owner-drawn-tab-holds'
import { holdTabPaneTree } from '../intents/layout-owner-pane-tree-holds'
import { installLayoutFrameApplyCheck } from '../testing/workspace-layout-frame-apply-check.test-fixture'
import type { LayoutFrameSource } from './layout-frame-stream'

const WT = 'repo-1::/work/retire'
const REMOTE_WT = 'remote-env-1::/work/remote'
const TAB_ID = 'tab-1'
const LEAF_A = '11111111-1111-4111-8111-111111111111'
const LEAF_B = '22222222-2222-4222-8222-222222222222'
const SINGLE_ROOT: TerminalPaneLayoutNode = { type: 'leaf', leafId: LEAF_A }
const SPLIT_ROOT: TerminalPaneLayoutNode = {
  type: 'split',
  direction: 'vertical',
  ratio: 0.5,
  first: { type: 'leaf', leafId: LEAF_A },
  second: { type: 'leaf', leafId: LEAF_B }
}

const listenersByKey = new Map<string, (frame: WorkspaceLayoutChangeFrame) => void>()

vi.mock('./runtime-layout-client', () => ({
  subscribeRuntimeLayout: (
    target: { kind: string; environmentId?: string },
    params: { environmentId?: string },
    onFrame: (frame: WorkspaceLayoutChangeFrame) => void,
    onStatus: (status: { state: 'live' }) => void
  ) => {
    const key =
      target.kind === 'environment'
        ? `env:${target.environmentId}`
        : params.environmentId
          ? `env:${params.environmentId}`
          : 'local'
    listenersByKey.set(key, onFrame)
    onStatus({ state: 'live' })
    return {
      close: () => {
        if (listenersByKey.get(key) === onFrame) {
          listenersByKey.delete(key)
        }
      }
    }
  }
}))

const { openWorkspaceLayoutFrameSync } = await import('./workspace-layout-frame-sync')

function makeLayout(
  key: string,
  panes: PublishedPane[],
  options?: {
    root?: TerminalPaneLayoutNode
    executionHostId?: ExecutionHostId
    color?: string | null
  }
): PublishedWorkspaceLayout {
  return {
    worktreeId: key,
    groups: [{ id: `grp-${TAB_ID}`, tabIds: [TAB_ID] }],
    groupLayout: { type: 'leaf', groupId: `grp-${TAB_ID}` },
    tabs: [
      {
        id: TAB_ID,
        kind: 'terminal',
        entityId: TAB_ID,
        executionHostId: options?.executionHostId ?? LOCAL_EXECUTION_HOST_ID,
        createdAt: 1_700_000_000_000,
        customTitle: null,
        color: options?.color ?? null,
        terminal: { root: options?.root ?? SINGLE_ROOT, panes }
      }
    ],
    editorFiles: [],
    browserTabs: []
  }
}

const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
}

describe('local replaced PTY retirement on workspace layout frame sync', () => {
  const oracleErrors: string[] = []
  const onError = (error: unknown) => oracleErrors.push(String(error))

  beforeEach(() => {
    vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
    listenersByKey.clear()
    oracleErrors.length = 0
    process.on('uncaughtException', onError)
  })

  afterEach(() => {
    process.off('uncaughtException', onError)
    vi.unstubAllEnvs()
  })

  function setupLocal(initialPanes: PublishedPane[], root: TerminalPaneLayoutNode = SINGLE_ROOT) {
    const store = createTestStore()
    store.setState({
      tabsByWorktree: { [WT]: [] },
      unifiedTabsByWorktree: { [WT]: [] },
      groupsByWorktree: { [WT]: [] }
    })
    const check = installLayoutFrameApplyCheck()
    const sync = openWorkspaceLayoutFrameSync(store)
    sync.start()
    const emit = async (frame: WorkspaceLayoutChangeFrame) => {
      listenersByKey.get('local')!(frame)
      await flushMicrotasks()
    }
    const records = (seq: number, changes: WorkspaceLayoutRecordChanges, epoch = 'epoch-1') =>
      emit({
        type: 'records',
        epoch,
        seq,
        workspaces: [{ change: 'records', key: WT, ...changes }]
      })
    const bind = (seq: number, set: PublishedPaneBinding[], epoch = 'epoch-1') =>
      records(seq, { bindings: { set } }, epoch)
    const init = () =>
      emit({
        type: 'snapshot',
        epoch: 'epoch-1',
        seq: 1,
        workspaces: [{ key: WT, layout: makeLayout(WT, initialPanes, { root }) }]
      })
    return { store, check, sync, emit, records, bind, init }
  }

  it('retires replaced local PTY on direct replacement, keeps scrollback/startup, one store write, and passes close check after attach', async () => {
    const { store, check, sync, bind, init } = setupLocal([
      { leafId: LEAF_A, ptyId: 'pty-old', ptyGeneration: 1 }
    ])
    try {
      await init()
      store.getState().updateTabPtyId(TAB_ID, 'pty-old')
      const scrollback = { [LEAF_A]: 'saved-scrollback' }
      const pendingStartup = { command: 'echo ok' }
      store.setState({
        localOnlyScrollbackByTabId: { [TAB_ID]: scrollback },
        pendingStartupByTabId: { [TAB_ID]: pendingStartup }
      })

      let writes = 0
      const unsub = store.subscribe(() => {
        writes += 1
      })
      check.forgetBuilds()

      await bind(2, [{ leafId: LEAF_A, ptyId: 'pty-new', ptyGeneration: 2 }])
      unsub()

      expect(writes).toBe(1)
      expect(check.fullBuilt).toEqual([])
      expect(check.workspaceBuilt).toEqual([])
      expect(check.failures).toEqual([])
      expect(oracleErrors).toEqual([])

      const afterFrame = store.getState()
      expect(afterFrame.terminalLayoutsByTabId[TAB_ID]?.ptyIdsByLeafId).toEqual({
        [LEAF_A]: 'pty-new'
      })
      expect(afterFrame.ptyIdsByTabId[TAB_ID]).toEqual([])
      expect(afterFrame.tabsByWorktree[WT]?.[0]?.ptyId).toBeNull()
      expect(afterFrame.localOnlyScrollbackByTabId[TAB_ID]).toBe(scrollback)
      expect(afterFrame.pendingStartupByTabId[TAB_ID]).toBe(pendingStartup)

      // No-op repeat frame keeps references unchanged.
      const { tabsByWorktree: tabsRef, ptyIdsByTabId: ptyIdsRef } = afterFrame
      await bind(3, [{ leafId: LEAF_A, ptyId: 'pty-new', ptyGeneration: 2 }])
      expect(store.getState().tabsByWorktree).toBe(tabsRef)
      expect(store.getState().ptyIdsByTabId).toBe(ptyIdsRef)

      // After local attach, tab counts only [new] and passes the resume-close binding check.
      store.getState().updateTabPtyId(TAB_ID, 'pty-new')
      const afterAttach = store.getState()
      expect(afterAttach.ptyIdsByTabId[TAB_ID]).toEqual(['pty-new'])
      expect(afterAttach.tabsByWorktree[WT]?.[0]?.ptyId).toBe('pty-new')
      const ptyIds = collectTabPtyIds(afterAttach, TAB_ID)
      const bindings = afterAttach.terminalLayoutsByTabId[TAB_ID]?.ptyIdsByLeafId ?? {}
      expect(ptyIds).toEqual(['pty-new'])
      expect(ptyIds.some((id) => !Object.values(bindings).includes(id))).toBe(false)
    } finally {
      sync.close()
      check.uninstall()
    }
  })

  it('retires across gapped unbound/starting frames and on workspace-rebuild and forced full-rebuild paths', async () => {
    const { store, check, sync, emit, records, bind, init } = setupLocal([
      { leafId: LEAF_A, ptyId: 'pty-1', ptyGeneration: 1 }
    ])
    try {
      await init()
      store.getState().updateTabPtyId(TAB_ID, 'pty-1')

      // Gapped unbound then starting frames preserve the last concrete baseline.
      await bind(2, [{ leafId: LEAF_A, ptyGeneration: 2 }])
      expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-1'])
      expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBe('pty-1')

      await bind(3, [{ leafId: LEAF_A, status: 'starting', ptyGeneration: 2 }])
      expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-1'])

      // Concrete replacement arrives at generation 3.
      await bind(4, [{ leafId: LEAF_A, ptyId: 'pty-2', ptyGeneration: 3 }])
      expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual([])
      expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBeNull()
      store.getState().updateTabPtyId(TAB_ID, 'pty-2')
      expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-2'])

      // Workspace rebuild path (tab metadata change + binding replacement).
      check.forgetBuilds()
      await records(5, {
        tabs: {
          set: [
            {
              id: TAB_ID,
              kind: 'terminal',
              entityId: TAB_ID,
              executionHostId: LOCAL_EXECUTION_HOST_ID,
              createdAt: 1_700_000_000_000,
              customTitle: null,
              color: '#ff0000',
              terminal: {}
            }
          ]
        },
        bindings: { set: [{ leafId: LEAF_A, ptyId: 'pty-3', ptyGeneration: 4 }] }
      })
      expect(check.workspaceBuilt).toContain(WT)
      expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual([])
      expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBeNull()
      store.getState().updateTabPtyId(TAB_ID, 'pty-3')

      // Forced full rebuild path (workspace frame).
      check.forgetBuilds()
      await emit({
        type: 'workspace',
        key: WT,
        seq: 6,
        layout: makeLayout(WT, [{ leafId: LEAF_A, ptyId: 'pty-4', ptyGeneration: 5 }], {
          color: '#ff0000'
        })
      })
      expect(check.fullBuilt).toContain(WT)
      expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual([])
      expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBeNull()
      expect(check.failures).toEqual([])
      expect(oracleErrors).toEqual([])
    } finally {
      sync.close()
      check.uninstall()
    }
  })

  it('preserves a newer local optimistic bind B across a still-A frame and subsequent echo B, plus unrelated local ids', async () => {
    const { store, check, sync, records, bind, init } = setupLocal([
      { leafId: LEAF_A, ptyId: 'pty-a', ptyGeneration: 1 }
    ])
    try {
      await init()
      store.getState().updateTabPtyId(TAB_ID, 'pty-a')

      // Window optimistically binds B ahead of main.
      store.getState().updateTabPtyId(TAB_ID, 'pty-b', 'pty-a')
      const layout = store.getState().terminalLayoutsByTabId[TAB_ID]!
      store.getState().setTabLayout(TAB_ID, { ...layout, ptyIdsByLeafId: { [LEAF_A]: 'pty-b' } })

      // Main emits a still-A frame (live title change while still on A/gen 1).
      await records(2, {
        paneTrees: {
          set: [
            { tabId: TAB_ID, root: SINGLE_ROOT, panes: [{ leafId: LEAF_A, liveTitle: 'busy' }] }
          ]
        }
      })
      expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-b'])
      expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBe('pty-b')

      // Main later echoes B/gen 2: retires only A (not B); B stays untouched with no extra mutations.
      const { ptyIdsByTabId: ptyIdsBeforeEcho, tabsByWorktree: tabsBeforeEcho } = store.getState()
      await bind(3, [{ leafId: LEAF_A, ptyId: 'pty-b', ptyGeneration: 2 }])
      expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-b'])
      expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBe('pty-b')
      expect(store.getState().ptyIdsByTabId).toBe(ptyIdsBeforeEcho)
      expect(store.getState().tabsByWorktree).toBe(tabsBeforeEcho)

      // Unrelated local id survives when B is replaced by C/gen 3 and becomes the row survivor.
      store.getState().updateTabPtyId(TAB_ID, 'pty-local-extra')
      await bind(4, [{ leafId: LEAF_A, ptyId: 'pty-c', ptyGeneration: 3 }])
      expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-local-extra'])
      expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBe('pty-local-extra')
      expect(check.failures).toEqual([])
      expect(oracleErrors).toEqual([])
    } finally {
      sync.close()
      check.uninstall()
    }
  })

  it('keeps live split siblings, falls back tab.ptyId to survivor, and preserves swapped or moved ids across sibling leaves', async () => {
    const { store, check, sync, bind, init } = setupLocal(
      [
        { leafId: LEAF_A, ptyId: 'pty-a', ptyGeneration: 1 },
        { leafId: LEAF_B, ptyId: 'pty-b', ptyGeneration: 1 }
      ],
      SPLIT_ROOT
    )
    try {
      await init()
      store.getState().updateTabPtyId(TAB_ID, 'pty-a')
      store.getState().updateTabPtyId(TAB_ID, 'pty-b')
      expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBe('pty-a')

      // Replace only LEAF_A: LEAF_B's live id stays and becomes tab.ptyId survivor.
      await bind(2, [{ leafId: LEAF_A, ptyId: 'pty-a2', ptyGeneration: 2 }])
      expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-b'])
      expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBe('pty-b')

      store.getState().updateTabPtyId(TAB_ID, 'pty-a2')
      expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-b', 'pty-a2'])

      // Swap pty-a2 and pty-b across sibling leaves: both remain bound, so neither retires.
      const { ptyIdsByTabId: ptyIdsBeforeSwap, tabsByWorktree: tabsBeforeSwap } = store.getState()
      await bind(3, [
        { leafId: LEAF_A, ptyId: 'pty-b', ptyGeneration: 3 },
        { leafId: LEAF_B, ptyId: 'pty-a2', ptyGeneration: 3 }
      ])
      expect(store.getState().ptyIdsByTabId).toBe(ptyIdsBeforeSwap)
      expect(store.getState().tabsByWorktree).toBe(tabsBeforeSwap)

      // Move pty-a2 to LEAF_A while LEAF_B gets pty-c: pty-a2 survives, pty-b retires.
      await bind(4, [
        { leafId: LEAF_A, ptyId: 'pty-a2', ptyGeneration: 4 },
        { leafId: LEAF_B, ptyId: 'pty-c', ptyGeneration: 4 }
      ])
      expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-a2'])
      expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBe('pty-a2')
      expect(check.failures).toEqual([])
      expect(oracleErrors).toEqual([])
    } finally {
      sync.close()
      check.uninstall()
    }
  })

  it('defers retirement for held tabs until redraw on release', async () => {
    const { store, check, sync, bind, init } = setupLocal([
      { leafId: LEAF_A, ptyId: 'pty-old', ptyGeneration: 1 }
    ])
    try {
      await init()
      store.getState().updateTabPtyId(TAB_ID, 'pty-old')

      const releasePaneTree = holdTabPaneTree(TAB_ID)
      const releaseDrawn = holdDrawnTabs([{ workspace: WT, ids: [TAB_ID] }])
      await bind(2, [{ leafId: LEAF_A, ptyId: 'pty-new', ptyGeneration: 2 }])
      expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-old'])
      expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBe('pty-old')

      releaseDrawn()
      await flushMicrotasks()
      expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-old'])

      releasePaneTree()
      await flushMicrotasks()
      expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual([])
      expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBeNull()
      expect(check.failures).toEqual([])
      expect(oracleErrors).toEqual([])
    } finally {
      sync.close()
      check.uninstall()
    }
  })

  it('handles same-id generation bump, missing generation, sleeping pane, epoch/release reset, and leaves paired projection unchanged', async () => {
    const { store, check, sync, emit, bind, init } = setupLocal([
      { leafId: LEAF_A, ptyId: 'pty-a', ptyGeneration: 1 }
    ])
    try {
      await init()
      store.getState().updateTabPtyId(TAB_ID, 'pty-a')

      // Same-id generation bump advances baseline without retiring.
      const { ptyIdsByTabId: ptyIdsRef, tabsByWorktree: tabsRef } = store.getState()
      await bind(2, [{ leafId: LEAF_A, ptyId: 'pty-a', ptyGeneration: 2 }])
      expect(store.getState().ptyIdsByTabId).toBe(ptyIdsRef)
      expect(store.getState().tabsByWorktree).toBe(tabsRef)

      // Equal generation after the same-id bump is not strictly increasing (baseline advanced to 2).
      await bind(3, [{ leafId: LEAF_A, ptyId: 'pty-same-gen', ptyGeneration: 2 }])
      expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-a'])
      expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBe('pty-a')

      // Missing generation is a no-op.
      await bind(4, [{ leafId: LEAF_A, ptyId: 'pty-no-gen' }])
      expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-a'])

      // Sleeping pane does not retire the observed local id.
      await bind(5, [{ leafId: LEAF_A, ptyId: 'pty-sleep', status: 'sleeping', ptyGeneration: 3 }])
      expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-a'])

      // Stream epoch reset (new snapshot, new records epoch, or release) clears prior observations.
      await emit({
        type: 'snapshot',
        epoch: 'epoch-2',
        seq: 1,
        workspaces: [
          {
            key: WT,
            layout: makeLayout(WT, [{ leafId: LEAF_A, ptyId: 'pty-epoch2', ptyGeneration: 4 }])
          }
        ]
      })
      expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-a'])

      store.getState().updateTabPtyId(TAB_ID, 'pty-epoch2', 'pty-a')
      await bind(1, [{ leafId: LEAF_A, ptyId: 'pty-epoch3', ptyGeneration: 5 }], 'epoch-3')
      expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-epoch2'])
      expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBe('pty-epoch2')

      store.getState().updateTabPtyId(TAB_ID, 'pty-epoch3', 'pty-epoch2')
      sync.release()
      await bind(2, [{ leafId: LEAF_A, ptyId: 'pty-after-release', ptyGeneration: 6 }], 'epoch-3')
      expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual(['pty-epoch3'])
      expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBe('pty-epoch3')

      store.getState().updateTabPtyId(TAB_ID, 'pty-after-release', 'pty-epoch3')
      await bind(3, [{ leafId: LEAF_A, ptyId: 'pty-final', ptyGeneration: 7 }], 'epoch-3')
      expect(store.getState().ptyIdsByTabId[TAB_ID]).toEqual([])
      expect(store.getState().tabsByWorktree[WT]?.[0]?.ptyId).toBeNull()
      expect(check.failures).toEqual([])
      expect(oracleErrors).toEqual([])
    } finally {
      sync.close()
      check.uninstall()
    }

    // Paired server projection remains intact (binds rows directly from frames).
    const remoteStore = createTestStore()
    remoteStore.setState({
      tabsByWorktree: { [REMOTE_WT]: [] },
      unifiedTabsByWorktree: { [REMOTE_WT]: [] },
      groupsByWorktree: { [REMOTE_WT]: [] }
    })
    const remoteSource: LayoutFrameSource = {
      target: { kind: 'environment', environmentId: 'env-1' },
      draws: () => (key) => key === REMOTE_WT
    }
    const remoteSync = openWorkspaceLayoutFrameSync(remoteStore, remoteSource)
    try {
      remoteSync.start()
      listenersByKey.get('env:env-1')!({
        type: 'snapshot',
        epoch: 'remote-1',
        seq: 1,
        workspaces: [
          {
            key: REMOTE_WT,
            layout: makeLayout(
              REMOTE_WT,
              [{ leafId: LEAF_A, ptyId: 'remote:env-1:h1', ptyGeneration: 1 }],
              { executionHostId: 'runtime:env-1' }
            )
          }
        ]
      })
      await flushMicrotasks()
      expect(remoteStore.getState().ptyIdsByTabId[TAB_ID]).toEqual(['remote:env-1:h1'])
      expect(remoteStore.getState().tabsByWorktree[REMOTE_WT]?.[0]?.ptyId).toBe('remote:env-1:h1')

      listenersByKey.get('env:env-1')!({
        type: 'records',
        epoch: 'remote-1',
        seq: 2,
        workspaces: [
          {
            change: 'records',
            key: REMOTE_WT,
            bindings: { set: [{ leafId: LEAF_A, ptyId: 'remote:env-1:h2', ptyGeneration: 2 }] }
          }
        ]
      })
      await flushMicrotasks()
      expect(remoteStore.getState().ptyIdsByTabId[TAB_ID]).toEqual(['remote:env-1:h2'])
      expect(remoteStore.getState().tabsByWorktree[REMOTE_WT]?.[0]?.ptyId).toBe('remote:env-1:h2')
      expect(oracleErrors).toEqual([])
    } finally {
      remoteSync.close()
    }
  })
})
