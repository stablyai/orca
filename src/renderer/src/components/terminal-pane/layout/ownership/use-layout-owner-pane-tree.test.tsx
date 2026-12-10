// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'
import type { TerminalLayoutSnapshot } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import {
  expectPaneToClose,
  expectPaneToMountUnfocused
} from '@/runtime/workspace-layout/intents/layout-owner-pane-intents'
import { buildWorkspaceSessionHostSnapshots } from '@/lib/workspace/persistence/workspace-session-host-persistence'
import { buildWorkspaceSessionPayload } from '@/lib/workspace/persistence/workspace-session'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { captureTerminalShutdownLayout } from '../../snapshots/terminal-shutdown-layout-capture'
import { hostPaneTitleUpdates } from '../../titles/use-host-pane-title-sync'
import type { TerminalPaneMountedController } from '../../mounting/use-terminal-pane-lifecycle-stage'
import { useLayoutOwnerPaneTree } from './use-layout-owner-pane-tree'

const WT = 'repo-local::/wt-1'
const TAB_ID = 'tab-1'
const LEAF_A = '11111111-1111-4111-8111-111111111111'
const LEAF_B = '22222222-2222-4222-8222-222222222222'
const LEAF_C = '33333333-3333-4333-8333-333333333333'

type FakePane = {
  id: number
  leafId: string
  container: HTMLDivElement
  terminal: {
    options: { scrollback?: number }
    buffer: {
      normal: { length: number }
      active: {
        type: 'normal'
        cursorX: number
        cursorY: number
        baseY: number
        viewportY: number
        length: number
        getLine: () => undefined
      }
    }
    rows: number
    cols: number
  }
  serializeAddon: { serialize: () => string }
}

function createFakePaneManager(args: {
  initialLeafId: string
  onLayoutChanged: () => void
  onActivePaneChange: (pane: FakePane) => void
  serializedTextByLeaf?: Record<string, string>
}) {
  let nextId = 1
  const panes = new Map<number, FakePane>()
  let activePaneId: number | null = null
  const makePane = (leafId: string): FakePane => {
    const id = nextId++
    const container = document.createElement('div')
    container.className = 'pane'
    container.dataset.leafId = leafId
    const pane: FakePane = {
      id,
      leafId,
      container,
      terminal: {
        options: { scrollback: 1000 },
        buffer: {
          normal: { length: 24 },
          active: {
            type: 'normal',
            cursorX: 0,
            cursorY: 0,
            baseY: 0,
            viewportY: 0,
            length: 24,
            getLine: () => undefined
          }
        },
        rows: 24,
        cols: 80
      },
      serializeAddon: {
        serialize: () => args.serializedTextByLeaf?.[leafId] ?? `scrollback:${leafId}`
      }
    }
    panes.set(id, pane)
    return pane
  }
  const initial = makePane(args.initialLeafId)
  activePaneId = initial.id

  const suppressState: { ref: { current: boolean } | null } = { ref: null }
  const manager = {
    suppressState,
    getPanes: () => [...panes.values()],
    getActivePane: () => (activePaneId !== null ? (panes.get(activePaneId) ?? null) : null),
    getNumericIdForLeaf: (leafId: string) => {
      for (const pane of panes.values()) {
        if (pane.leafId === leafId) {
          return pane.id
        }
      }
      return null
    },
    getLeafId: (paneId: number) => panes.get(paneId)?.leafId ?? null,
    setActivePane: (paneId: number) => {
      const pane = panes.get(paneId)
      if (!pane) {
        return
      }
      activePaneId = paneId
      args.onActivePaneChange(pane)
    },
    splitPaneAroundLeafIds: (
      _sourceLeafIds: readonly string[],
      sourcePaneId: number,
      _direction: 'vertical' | 'horizontal',
      opts?: { leafId?: string }
    ) => {
      if (!panes.has(sourcePaneId)) {
        return null
      }
      const created = makePane(opts?.leafId ?? `leaf-${nextId}`)
      activePaneId = created.id
      args.onLayoutChanged()
      return created
    },
    closePane: (paneId: number, successorLeafId?: string) => {
      const target = panes.get(paneId)
      if (!target) {
        return
      }
      panes.delete(paneId)
      if (activePaneId === paneId) {
        const successor = successorLeafId
          ? [...panes.values()].find((p) => p.leafId === successorLeafId)
          : [...panes.values()].at(-1)
        activePaneId = successor?.id ?? null
      }
      args.onLayoutChanged()
    },
    applyLayoutGeometry: vi.fn(() => false)
  }
  return manager
}

function asMountedController(value: unknown): TerminalPaneMountedController {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Test harness supplies every controller field read by useLayoutOwnerPaneTree.
  return value as TerminalPaneMountedController
}

function asShutdownManager(
  value: unknown
): Parameters<typeof captureTerminalShutdownLayout>[0]['manager'] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakePaneManager implements the PaneManager methods read by captureTerminalShutdownLayout.
  return value as Parameters<typeof captureTerminalShutdownLayout>[0]['manager']
}

function Harness({
  layout,
  manager,
  persistLayoutSnapshot,
  setTabLayout,
  transports,
  closePaneLocally
}: {
  layout: TerminalLayoutSnapshot
  manager: ReturnType<typeof createFakePaneManager>
  persistLayoutSnapshot: () => void
  setTabLayout: (tabId: string, next: TerminalLayoutSnapshot | null) => void
  transports: Map<number, { getPtyId: () => string | null }>
  closePaneLocally?: (paneId: number, leafId: string, reason: 'user') => void
}) {
  const managerRef = useRef(manager)
  const expandedPaneIdRef = useRef<number | null>(null)
  const paneTransportsRef = useRef(transports)
  const suppressLayoutPersistRef = useRef(false)
  manager.suppressState.ref = suppressLayoutPersistRef

  const controller = asMountedController({
    tabId: TAB_ID,
    worktreeId: WT,
    restoredLayout: layout,
    isolatedPaneKey: null,
    terminalManager: manager,
    managerRef,
    expandedPaneIdRef,
    paneTransportsRef,
    suppressLayoutPersistRef,
    persistLayoutSnapshot,
    setTabLayout,
    closePaneLocally:
      closePaneLocally ??
      ((paneId: number) => {
        manager.closePane(paneId)
      })
  })

  useLayoutOwnerPaneTree(controller)
  return null
}

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  'useLayoutOwnerPaneTree main-owned frame reconciliation',
  () => {
    it('does not call persistLayoutSnapshot or write setTabLayout back on split, reorder, or close frames, and preserves scrollback and titles', () => {
      const persistLayoutSnapshot = vi.fn()
      const setTabLayout = vi.fn((tabId: string, next: TerminalLayoutSnapshot | null) => {
        useAppStore.getState().setTabLayout(tabId, next)
      })
      const manager = createFakePaneManager({
        initialLeafId: LEAF_A,
        onLayoutChanged: () => {
          if (!manager.suppressState.ref?.current) {
            persistLayoutSnapshot()
          }
        },
        onActivePaneChange: () => {
          if (!manager.suppressState.ref?.current) {
            persistLayoutSnapshot()
          }
        }
      })
      const transports = new Map<number, { getPtyId: () => string | null }>([
        [manager.getNumericIdForLeaf(LEAF_A)!, { getPtyId: () => 'pty-a' }]
      ])

      const initialLayout: TerminalLayoutSnapshot = {
        root: { type: 'leaf', leafId: LEAF_A },
        activeLeafId: LEAF_A,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF_A]: 'pty-a' },
        buffersByLeafId: { [LEAF_A]: 'saved-scrollback-a' },
        scrollbackRefsByLeafId: { [LEAF_A]: 'ref-a' },
        titlesByLeafId: { [LEAF_A]: 'Server' }
      }
      useAppStore.setState({
        repos: [{ ...TEST_REPO, id: 'repo-local', executionHostId: 'local' }],
        worktreesByRepo: {
          'repo-local': [makeWorktree({ id: WT, repoId: 'repo-local', path: '/wt-1' })]
        },
        tabsByWorktree: {
          [WT]: [makeTab({ id: TAB_ID, worktreeId: WT, ptyId: 'pty-a' })]
        },
        terminalLayoutsByTabId: { [TAB_ID]: initialLayout }
      })

      const { rerender } = render(
        <Harness
          layout={initialLayout}
          manager={manager}
          persistLayoutSnapshot={persistLayoutSnapshot}
          setTabLayout={setTabLayout}
          transports={transports}
        />
      )

      // Main sends a splitPane frame (LEAF_B is unbound until startPane binds it).
      const splitLayout: TerminalLayoutSnapshot = {
        ...initialLayout,
        root: {
          type: 'split',
          direction: 'vertical',
          ratio: 0.5,
          first: { type: 'leaf', leafId: LEAF_A },
          second: { type: 'leaf', leafId: LEAF_B }
        },
        titlesByLeafId: { [LEAF_A]: 'Server', [LEAF_B]: 'Logs' }
      }
      useAppStore.setState({
        terminalLayoutsByTabId: { [TAB_ID]: splitLayout }
      })
      rerender(
        <Harness
          layout={splitLayout}
          manager={manager}
          persistLayoutSnapshot={persistLayoutSnapshot}
          setTabLayout={setTabLayout}
          transports={transports}
        />
      )

      // Mounted DOM reconciled to 2 panes without calling persistLayoutSnapshot or setTabLayout back.
      expect(manager.getPanes().map((p) => p.leafId)).toEqual([LEAF_A, LEAF_B])
      expect(persistLayoutSnapshot).not.toHaveBeenCalled()
      expect(setTabLayout).not.toHaveBeenCalled()

      // Window-local scrollback, scrollback refs, titles, and activeLeafId stay intact in the store.
      const storedAfterSplit = useAppStore.getState().terminalLayoutsByTabId[TAB_ID]!
      expect(storedAfterSplit).toBe(splitLayout)
      expect(storedAfterSplit.buffersByLeafId).toEqual({ [LEAF_A]: 'saved-scrollback-a' })
      expect(storedAfterSplit.scrollbackRefsByLeafId).toEqual({ [LEAF_A]: 'ref-a' })
      expect(storedAfterSplit.titlesByLeafId).toEqual({ [LEAF_A]: 'Server', [LEAF_B]: 'Logs' })
      expect(storedAfterSplit.activeLeafId).toBe(LEAF_A)

      // Host title sync surfaces main's titles for both mounted panes without any write-back.
      const titleUpdates = hostPaneTitleUpdates({
        layout: storedAfterSplit,
        panes: manager.getPanes(),
        shownTitles: {}
      })
      expect(titleUpdates.get(manager.getNumericIdForLeaf(LEAF_A)!)).toBe('Server')
      expect(titleUpdates.get(manager.getNumericIdForLeaf(LEAF_B)!)).toBe('Logs')

      // Main sends a movePane / equalizePanes frame.
      const reorderedLayout: TerminalLayoutSnapshot = {
        ...splitLayout,
        root: {
          type: 'split',
          direction: 'horizontal',
          ratio: 0.4,
          first: { type: 'leaf', leafId: LEAF_B },
          second: { type: 'leaf', leafId: LEAF_A }
        }
      }
      useAppStore.setState({
        terminalLayoutsByTabId: { [TAB_ID]: reorderedLayout }
      })
      rerender(
        <Harness
          layout={reorderedLayout}
          manager={manager}
          persistLayoutSnapshot={persistLayoutSnapshot}
          setTabLayout={setTabLayout}
          transports={transports}
        />
      )
      expect(manager.applyLayoutGeometry).toHaveBeenCalledWith(reorderedLayout.root, true)
      expect(persistLayoutSnapshot).not.toHaveBeenCalled()
      expect(setTabLayout).not.toHaveBeenCalled()

      // Shutdown capture + restart snapshot preserves both panes' scrollback, titles, and activeLeafId.
      const leafBPaneId = manager.getNumericIdForLeaf(LEAF_B)!
      transports.set(leafBPaneId, { getPtyId: () => 'pty-b' })
      const boundSplitLayout: TerminalLayoutSnapshot = {
        ...reorderedLayout,
        activeLeafId: LEAF_B,
        ptyIdsByLeafId: { [LEAF_A]: 'pty-a', [LEAF_B]: 'pty-b' }
      }
      const captured = captureTerminalShutdownLayout({
        manager: asShutdownManager(manager),
        paneTransports: transports,
        existingLayout: boundSplitLayout,
        captureBuffers: true
      })
      expect(captured.activeLeafId).toBe(LEAF_B)
      expect(captured.titlesByLeafId).toEqual({ [LEAF_A]: 'Server', [LEAF_B]: 'Logs' })
      expect(captured.buffersByLeafId?.[LEAF_A]).toContain(`scrollback:${LEAF_A}`)
      expect(captured.buffersByLeafId?.[LEAF_B]).toContain(`scrollback:${LEAF_B}`)
      expect(captured.scrollbackRefsByLeafId).toEqual({ [LEAF_A]: 'ref-a' })

      useAppStore.setState({
        terminalLayoutsByTabId: { [TAB_ID]: captured },
        ptyIdsByTabId: { [TAB_ID]: ['pty-a', 'pty-b'] }
      })
      const payload = buildWorkspaceSessionPayload(useAppStore.getState())
      const { snapshots } = buildWorkspaceSessionHostSnapshots(payload, useAppStore.getState())
      expect(snapshots[0]?.view?.panes?.[TAB_ID]).toEqual({
        activeLeafId: LEAF_B,
        expandedLeafId: null
      })

      // Main sends a closePane frame for LEAF_B: pane closes with zero persistLayoutSnapshot write-backs.
      expectPaneToClose(TAB_ID, LEAF_B, 'user')
      const closedLayout: TerminalLayoutSnapshot = {
        ...initialLayout,
        activeLeafId: LEAF_A,
        ptyIdsByLeafId: { [LEAF_A]: 'pty-a' },
        titlesByLeafId: { [LEAF_A]: 'Server' }
      }
      useAppStore.setState({
        terminalLayoutsByTabId: { [TAB_ID]: closedLayout }
      })
      rerender(
        <Harness
          layout={closedLayout}
          manager={manager}
          persistLayoutSnapshot={persistLayoutSnapshot}
          setTabLayout={setTabLayout}
          transports={transports}
        />
      )
      expect(manager.getPanes().map((p) => p.leafId)).toEqual([LEAF_A])
      expect(persistLayoutSnapshot).not.toHaveBeenCalled()
      expect(setTabLayout).not.toHaveBeenCalled()
    })

    it('syncs activeLeafId without DOM serialization when closing the active pane picks a spatial sibling successor, and preserves unfocused split focus', () => {
      const persistLayoutSnapshot = vi.fn()
      const setTabLayout = vi.fn((tabId: string, next: TerminalLayoutSnapshot | null) => {
        useAppStore.getState().setTabLayout(tabId, next)
      })
      const manager = createFakePaneManager({
        initialLeafId: LEAF_A,
        onLayoutChanged: () => {
          if (!manager.suppressState.ref?.current) {
            persistLayoutSnapshot()
          }
        },
        onActivePaneChange: () => {
          if (!manager.suppressState.ref?.current) {
            persistLayoutSnapshot()
          }
        }
      })
      // Mount LEAF_B and LEAF_C so all three are bound and LEAF_C is active.
      const paneA = manager.getNumericIdForLeaf(LEAF_A)!
      const paneB = manager.splitPaneAroundLeafIds([LEAF_A], paneA, 'vertical', {
        leafId: LEAF_B
      })!
      const paneC = manager.splitPaneAroundLeafIds([LEAF_B], paneB.id, 'horizontal', {
        leafId: LEAF_C
      })!
      persistLayoutSnapshot.mockClear()

      const transports = new Map<number, { getPtyId: () => string | null }>([
        [paneA, { getPtyId: () => 'pty-a' }],
        [paneB.id, { getPtyId: () => 'pty-b' }],
        [paneC.id, { getPtyId: () => 'pty-c' }]
      ])

      const threePaneLayout: TerminalLayoutSnapshot = {
        root: {
          type: 'split',
          direction: 'vertical',
          first: { type: 'leaf', leafId: LEAF_A },
          second: {
            type: 'split',
            direction: 'horizontal',
            first: { type: 'leaf', leafId: LEAF_B },
            second: { type: 'leaf', leafId: LEAF_C }
          }
        },
        activeLeafId: LEAF_C,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF_A]: 'pty-a', [LEAF_B]: 'pty-b', [LEAF_C]: 'pty-c' },
        buffersByLeafId: { [LEAF_A]: 'buf-a', [LEAF_B]: 'buf-b' },
        titlesByLeafId: { [LEAF_A]: 'One', [LEAF_B]: 'Two', [LEAF_C]: 'Three' }
      }
      useAppStore.setState({
        terminalLayoutsByTabId: { [TAB_ID]: threePaneLayout }
      })

      const { rerender } = render(
        <Harness
          layout={threePaneLayout}
          manager={manager}
          persistLayoutSnapshot={persistLayoutSnapshot}
          setTabLayout={setTabLayout}
          transports={transports}
        />
      )

      // Closing active LEAF_C: main's frame falls back activeLeafId to LEAF_A, while PaneManager focuses sibling LEAF_B.
      expectPaneToClose(TAB_ID, LEAF_C, 'user')
      const afterCloseLayout: TerminalLayoutSnapshot = {
        root: {
          type: 'split',
          direction: 'vertical',
          first: { type: 'leaf', leafId: LEAF_A },
          second: { type: 'leaf', leafId: LEAF_B }
        },
        activeLeafId: LEAF_A,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF_A]: 'pty-a', [LEAF_B]: 'pty-b' },
        buffersByLeafId: { [LEAF_A]: 'buf-a', [LEAF_B]: 'buf-b' },
        titlesByLeafId: { [LEAF_A]: 'One', [LEAF_B]: 'Two' }
      }
      useAppStore.setState({
        terminalLayoutsByTabId: { [TAB_ID]: afterCloseLayout }
      })
      rerender(
        <Harness
          layout={afterCloseLayout}
          manager={manager}
          persistLayoutSnapshot={persistLayoutSnapshot}
          setTabLayout={setTabLayout}
          transports={transports}
        />
      )

      // Zero persistLayoutSnapshot calls (no DOM walk), yet activeLeafId synced to LEAF_B while keeping scrollback/titles intact.
      expect(persistLayoutSnapshot).not.toHaveBeenCalled()
      expect(manager.getActivePane()?.leafId).toBe(LEAF_B)
      expect(useAppStore.getState().terminalLayoutsByTabId[TAB_ID]).toEqual({
        ...afterCloseLayout,
        activeLeafId: LEAF_B
      })

      // Unfocused pre-bound split keeps focus on LEAF_B with zero write-backs.
      setTabLayout.mockClear()
      expectPaneToMountUnfocused(TAB_ID, LEAF_C)
      const unfocusedSplitLayout: TerminalLayoutSnapshot = {
        ...threePaneLayout,
        activeLeafId: LEAF_B
      }
      useAppStore.setState({
        terminalLayoutsByTabId: { [TAB_ID]: unfocusedSplitLayout }
      })
      rerender(
        <Harness
          layout={unfocusedSplitLayout}
          manager={manager}
          persistLayoutSnapshot={persistLayoutSnapshot}
          setTabLayout={setTabLayout}
          transports={transports}
        />
      )
      expect(manager.getActivePane()?.leafId).toBe(LEAF_B)
      expect(persistLayoutSnapshot).not.toHaveBeenCalled()
      expect(setTabLayout).not.toHaveBeenCalled()
    })
  }
)
