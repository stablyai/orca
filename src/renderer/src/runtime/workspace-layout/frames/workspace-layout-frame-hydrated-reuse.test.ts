import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { NO_HELD_TABS } from '@/store/workspace-layout/frames/workspace-layout-frame-held-tabs'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutChangeFrame } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import {
  fullLayoutFrameBuildPatch,
  layoutFrameFlushPatch,
  type LayoutFrameBuildHolds
} from './workspace-layout-frame-builds'
import { partitionReusableHydratedWorkspaces } from './workspace-layout-frame-hydrated-reuse'

const WS_A = 'repo-1::/tmp/ws-a'
const WS_B = 'repo-1::/tmp/ws-b'
const GROUP_A = 'group-a'
const GROUP_B = 'group-b'
const TAB_A = '11111111-1111-4111-8111-111111111111'
const LEAF_A1 = '22222222-2222-4222-8222-222222222222'
const LEAF_A2 = '33333333-3333-4333-8333-333333333333'
const CHAT_A = '44444444-4444-4444-8444-444444444444'
const FILE_PATH_A = '/tmp/ws-a/src/index.ts'
const BROWSER_A = 'browser-a'
const PAGE_A = 'page-a'
const TAB_B = '55555555-5555-4555-8555-555555555555'
const LEAF_B = '66666666-6666-4666-8666-666666666666'

const NO_HOLDS: LayoutFrameBuildHolds = {
  keepsTerminalLayout: () => false,
  newRowFields: () => null,
  held: NO_HELD_TABS,
  hidesHosted: 'everyHosted'
}

function makeRichPublishedLayout(worktreeId = WS_A): PublishedWorkspaceLayout {
  return {
    worktreeId,
    groups: [{ id: GROUP_A, tabIds: [TAB_A, CHAT_A, FILE_PATH_A, BROWSER_A] }],
    groupLayout: { type: 'leaf', groupId: GROUP_A },
    tabs: [
      {
        id: TAB_A,
        kind: 'terminal',
        entityId: TAB_A,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        createdAt: 100,
        customTitle: null,
        generatedTitle: 'Fix startup',
        color: null,
        viewMode: 'terminal',
        terminal: {
          root: {
            type: 'split',
            direction: 'vertical',
            ratio: 0.5,
            first: { type: 'leaf', leafId: LEAF_A1 },
            second: { type: 'leaf', leafId: LEAF_A2 }
          },
          panes: [
            { leafId: LEAF_A1, title: 'zsh' },
            { leafId: LEAF_A2, title: 'codex' }
          ],
          defaultTitle: 'Terminal 1'
        }
      },
      {
        id: CHAT_A,
        kind: 'agent-session',
        entityId: CHAT_A,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        createdAt: 200,
        customTitle: null,
        color: null,
        viewMode: 'chat',
        agentSessionAgent: 'codex'
      },
      {
        id: FILE_PATH_A,
        kind: 'editor',
        entityId: FILE_PATH_A,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        createdAt: 300,
        customTitle: null,
        color: null
      },
      {
        id: BROWSER_A,
        kind: 'browser',
        entityId: BROWSER_A,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        createdAt: 400,
        customTitle: null,
        color: null
      }
    ],
    editorFiles: [
      {
        filePath: FILE_PATH_A,
        relativePath: 'src/index.ts',
        language: 'typescript'
      }
    ],
    browserTabs: [
      {
        id: BROWSER_A,
        createdAt: 400,
        label: 'Docs',
        pageIds: [PAGE_A]
      }
    ]
  }
}

function makeHydratedStore(layout: PublishedWorkspaceLayout) {
  const store = createTestStore()
  const basePatch = fullLayoutFrameBuildPatch(
    store.getState(),
    { [layout.worktreeId]: layout },
    [layout.worktreeId],
    NO_HOLDS
  )
  store.setState(basePatch)
  // Simulate persisted lastGridsByLeafId and scrollbackRefsByLeafId carried over from startup hydration.
  const currentTerminal = store.getState().terminalLayoutsByTabId[TAB_A]!
  store.setState({
    terminalLayoutsByTabId: {
      ...store.getState().terminalLayoutsByTabId,
      [TAB_A]: {
        ...currentTerminal,
        lastGridsByLeafId: { [LEAF_A1]: { cols: 120, rows: 36 } },
        scrollbackRefsByLeafId: { [LEAF_A1]: 'scrollback-ref-1' }
      }
    }
  })
  return store
}

describe('hydrated workspace layout reuse on initial frame flush', () => {
  beforeEach(() => {
    vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('reuses canonical unchanged workspaces, strips lastGridsByLeafId, and matches fullLayoutFrameBuildPatch', () => {
    const layout = makeRichPublishedLayout()
    const store = makeHydratedStore(layout)
    const before = store.getState()
    const cache = { [WS_A]: layout }

    const partition = partitionReusableHydratedWorkspaces(before, cache, [WS_A], NO_HOLDS)
    expect(partition).toEqual({
      reused: [WS_A],
      needsFullBuild: [],
      normalizeTerminalLayoutTabIds: [TAB_A],
      normalizeUnifiedWorkspaces: []
    })

    const result = layoutFrameFlushPatch(
      before,
      cache,
      { fullBuilt: [WS_A], workspaceBuilt: [], rebound: [] },
      NO_HOLDS
    )
    expect(result.actualFullBuilt).toEqual([])
    const expected = fullLayoutFrameBuildPatch(before, cache, [WS_A], NO_HOLDS)
    expect({ ...before, ...result.patch }).toEqual({ ...before, ...expected })
    expect(result.patch.terminalLayoutsByTabId?.[TAB_A]?.lastGridsByLeafId).toBeUndefined()
    expect(result.patch.terminalLayoutsByTabId?.[TAB_A]?.scrollbackRefsByLeafId).toEqual({
      [LEAF_A1]: 'scrollback-ref-1'
    })

    // Disk-hydrated tabs lacking executionHostId / viewMode / ptyIdsByLeafId reuse and normalize byte-for-byte.
    const { ptyIdsByLeafId: _omitted, ...diskLayout } = before.terminalLayoutsByTabId[TAB_A]!
    const diskState = {
      ...before,
      terminalLayoutsByTabId: { ...before.terminalLayoutsByTabId, [TAB_A]: diskLayout },
      unifiedTabsByWorktree: {
        ...before.unifiedTabsByWorktree,
        [WS_A]: before.unifiedTabsByWorktree[WS_A]!.map((t) => ({
          ...t,
          executionHostId: undefined,
          ...(t.contentType === 'terminal' ? { viewMode: undefined } : {})
        }))
      }
    }
    const diskPart = partitionReusableHydratedWorkspaces(diskState, cache, [WS_A], NO_HOLDS)
    expect(diskPart).toEqual({
      reused: [WS_A],
      needsFullBuild: [],
      normalizeTerminalLayoutTabIds: [TAB_A],
      normalizeUnifiedWorkspaces: [WS_A]
    })
    const diskResult = layoutFrameFlushPatch(
      diskState,
      cache,
      { fullBuilt: [WS_A], workspaceBuilt: [], rebound: [] },
      NO_HOLDS
    )
    const diskExpected = fullLayoutFrameBuildPatch(diskState, cache, [WS_A], NO_HOLDS)
    expect({ ...diskState, ...diskResult.patch }).toEqual({ ...diskState, ...diskExpected })
  })

  it('falls back to full build on legacy shapes, mismatches, live titles, pending starts, and held tabs', () => {
    const layout = makeRichPublishedLayout()

    // 1. Legacy missing terminal layout root
    {
      const store = makeHydratedStore(layout)
      const { [TAB_A]: _removed, ...withoutLayout } = store.getState().terminalLayoutsByTabId
      store.setState({ terminalLayoutsByTabId: withoutLayout })
      const p = partitionReusableHydratedWorkspaces(
        store.getState(),
        { [WS_A]: layout },
        [WS_A],
        NO_HOLDS
      )
      expect(p.needsFullBuild).toEqual([WS_A])
    }

    // 2. Mismatched unifiedTab executionHostId
    {
      const store = makeHydratedStore(layout)
      const tabs = store
        .getState()
        .unifiedTabsByWorktree[WS_A]!.map((t, idx) =>
          idx === 0 ? { ...t, executionHostId: 'ssh:other-host' as const } : t
        )
      store.setState({ unifiedTabsByWorktree: { [WS_A]: tabs } })
      const p = partitionReusableHydratedWorkspaces(
        store.getState(),
        { [WS_A]: layout },
        [WS_A],
        NO_HOLDS
      )
      expect(p.needsFullBuild).toEqual([WS_A])
    }

    // 3. Pane with liveTitle
    {
      const store = makeHydratedStore(layout)
      const withLiveTitle: PublishedWorkspaceLayout = {
        ...layout,
        tabs: layout.tabs.map((tab) =>
          tab.id === TAB_A && tab.terminal
            ? {
                ...tab,
                terminal: {
                  ...tab.terminal,
                  panes: [
                    { ...tab.terminal.panes[0]!, liveTitle: '✳ Running' },
                    tab.terminal.panes[1]!
                  ]
                }
              }
            : tab
        )
      }
      const p = partitionReusableHydratedWorkspaces(
        store.getState(),
        { [WS_A]: withLiveTitle },
        [WS_A],
        NO_HOLDS
      )
      expect(p.needsFullBuild).toEqual([WS_A])
    }

    // 4. Pane with pending start status
    {
      const store = makeHydratedStore(layout)
      const withStartStatus: PublishedWorkspaceLayout = {
        ...layout,
        tabs: layout.tabs.map((tab) =>
          tab.id === TAB_A && tab.terminal
            ? {
                ...tab,
                terminal: {
                  ...tab.terminal,
                  panes: [{ ...tab.terminal.panes[0]!, status: 'starting' }, tab.terminal.panes[1]!]
                }
              }
            : tab
        )
      }
      const p = partitionReusableHydratedWorkspaces(
        store.getState(),
        { [WS_A]: withStartStatus },
        [WS_A],
        NO_HOLDS
      )
      expect(p.needsFullBuild).toEqual([WS_A])
    }

    // 5. Held tab in workspace
    {
      const store = makeHydratedStore(layout)
      const holdsWithTab: LayoutFrameBuildHolds = {
        ...NO_HOLDS,
        held: {
          isTabHeld: (ws, id) => ws === WS_A && id === TAB_A,
          isGroupLayoutHeld: () => false
        }
      }
      const p = partitionReusableHydratedWorkspaces(
        store.getState(),
        { [WS_A]: layout },
        [WS_A],
        holdsWithTab
      )
      expect(p.needsFullBuild).toEqual([WS_A])
    }

    // 6. Browser tab missing persisted pages
    {
      const store = makeHydratedStore(layout)
      store.setState({ browserPagesByWorkspace: {} })
      const p = partitionReusableHydratedWorkspaces(
        store.getState(),
        { [WS_A]: layout },
        [WS_A],
        NO_HOLDS
      )
      expect(p.needsFullBuild).toEqual([WS_A])
    }

    // 7. Open editor files with unset activeFileIdByWorktree must fall back to full build
    {
      const store = makeHydratedStore(layout)
      store.setState({ activeFileIdByWorktree: {} })
      const p = partitionReusableHydratedWorkspaces(
        store.getState(),
        { [WS_A]: layout },
        [WS_A],
        NO_HOLDS
      )
      expect(p.needsFullBuild).toEqual([WS_A])
    }

    // 7. Editor draft in frame
    {
      const store = makeHydratedStore(layout)
      const withDraft: PublishedWorkspaceLayout = {
        ...layout,
        editorDrafts: { [FILE_PATH_A]: { dirtyDraftContent: 'unsaved' } }
      }
      const p = partitionReusableHydratedWorkspaces(
        store.getState(),
        { [WS_A]: withDraft },
        [WS_A],
        NO_HOLDS
      )
      expect(p.needsFullBuild).toEqual([WS_A])
    }
  })

  it('passes ORCA_LAYOUT_CACHE_ORACLE full-recompute check in openWorkspaceLayoutFrameSync for mixed reused and legacy workspaces', async () => {
    let onFrame: ((frame: WorkspaceLayoutChangeFrame) => void) | null = null
    vi.resetModules()
    vi.doMock('@/runtime/workspace-layout/frames/runtime-layout-client', () => ({
      subscribeRuntimeLayout: (
        _target: unknown,
        _params: unknown,
        cb: (frame: WorkspaceLayoutChangeFrame) => void
      ) => {
        onFrame = cb
        return { close: () => {} }
      }
    }))
    try {
      const { openWorkspaceLayoutFrameSync } =
        await import('@/runtime/workspace-layout/frames/workspace-layout-frame-sync')
      const { observeLayoutFrameApply: observeApply } =
        await import('@/runtime/workspace-layout/testing/workspace-layout-frame-apply-observer')
      const layoutA = makeRichPublishedLayout(WS_A)
      const layoutB: PublishedWorkspaceLayout = {
        worktreeId: WS_B,
        groups: [{ id: GROUP_B, tabIds: [TAB_B] }],
        groupLayout: { type: 'leaf', groupId: GROUP_B },
        tabs: [
          {
            id: TAB_B,
            kind: 'terminal',
            entityId: TAB_B,
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            createdAt: 500,
            customTitle: null,
            color: null,
            terminal: {
              root: { type: 'leaf', leafId: LEAF_B },
              panes: [{ leafId: LEAF_B }],
              defaultTitle: 'Terminal 1'
            }
          }
        ],
        editorFiles: [],
        browserTabs: []
      }
      const store = makeHydratedStore(layoutA)
      // WS_B has legacy empty store slices -> must fall back to full build while WS_A is reused.
      store.setState({
        groupsByWorktree: { ...store.getState().groupsByWorktree, [WS_B]: [] },
        unifiedTabsByWorktree: { ...store.getState().unifiedTabsByWorktree, [WS_B]: [] }
      })

      let observedFullBuilt: readonly string[] = []
      observeApply((obs) => {
        observedFullBuilt = obs.fullBuilt
      })
      const sync = openWorkspaceLayoutFrameSync(store)
      try {
        sync.start()
        onFrame!({
          type: 'snapshot',
          epoch: 'e-init',
          seq: 1,
          workspaces: [
            { key: WS_A, layout: layoutA },
            { key: WS_B, layout: layoutB }
          ]
        })
        await Promise.resolve()

        // WS_A was reused (verified against full build by verifyRendererFrameApply); WS_B ran full build.
        expect(observedFullBuilt).toEqual([WS_B])
        expect(store.getState().tabsByWorktree[WS_B]?.map((t) => t.id)).toEqual([TAB_B])
        expect(store.getState().terminalLayoutsByTabId[TAB_A]?.lastGridsByLeafId).toBeUndefined()
      } finally {
        sync.close()
        observeApply(null)
      }
    } finally {
      vi.doUnmock('@/runtime/workspace-layout/frames/runtime-layout-client')
      vi.resetModules()
    }
  })
})
