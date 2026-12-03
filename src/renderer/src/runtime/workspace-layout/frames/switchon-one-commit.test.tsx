// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { Profiler } from 'react'
import { unstable_batchedUpdates } from 'react-dom'
import type { DragEndEvent, DragMoveEvent, DragStartEvent } from '@dnd-kit/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { CreateTerminalTabCommand } from '../../../../../shared/rpc-contract/workspace-layout/workspace-layout-terminal-tab-params'
import type { WorkspaceLayoutChangeFrame } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { _resetLayoutFramePositionForTests } from '@/runtime/workspace-layout/frames/layout-frame-position'
import { provideLayoutFrameTerminalPanes } from '@/runtime/workspace-layout/frames/layout-frame-terminal-panes'
import {
  isDrawnGroupLayoutHeld,
  isDrawnTabHeld
} from '@/runtime/workspace-layout/intents/layout-owner-drawn-tab-holds'
import { hasHeldDragEnds } from '@/runtime/workspace-layout/intents/layout-owner-pane-intents'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import { installLayoutFrameApplyCheck } from '@/runtime/workspace-layout/testing/workspace-layout-frame-apply-check.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { resetPaneStartOwnersForTests } from '@/store/terminals/tabs/creation/pane-start-owner'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { useTabDragSplit } from '@/components/tab-group/drag/useTabDragSplit'
import type { TabDragItemData, TabPaneDropData } from '@/components/tab-group/drag/tab-drag-data'
import { recordTabDragPointer } from '@/components/tab-group/drag/tab-drag-pointer'

const mocks = vi.hoisted(
  (): {
    emitStartingStatus: boolean
    lastCreated: { workspace: string; tabId: string; leafId: string } | null
  } => ({
    emitStartingStatus: true,
    lastCreated: null
  })
)

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => {
  const { layoutApplyTestTransport: transport, runtimeRpcClientWithLayoutApply } =
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  const actual = await importOriginal<typeof RuntimeRpcCallModule>()
  const base = runtimeRpcClientWithLayoutApply({
    ...actual,
    callRuntimeRpc: vi.fn().mockResolvedValue({ ok: true })
  })
  async function callRuntimeRpc<TResult>(
    target: Parameters<typeof actual.callRuntimeRpc>[0],
    method: string,
    params?: unknown,
    options?: Parameters<typeof actual.callRuntimeRpc>[3]
  ): Promise<TResult> {
    if (
      target.kind === 'local' &&
      method === 'terminal.create' &&
      typeof params === 'object' &&
      params !== null &&
      'windowTabCreate' in params
    ) {
      const parsed = CreateTerminalTabCommand.parse(params.windowTabCreate)
      mocks.lastCreated = {
        workspace: parsed.workspace,
        tabId: parsed.tabId,
        leafId: parsed.leafId
      }
      const reply = await transport.call({ command: parsed })
      const response = reply.ok
        ? { terminal: { ptyId: 'pty-created' }, frameSeq: reply.frameSeq }
        : { refused: reply.code, frameSeq: reply.frameSeq }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: terminal.create returns WindowTabCreateReply.
      return response as TResult
    }
    return base.callRuntimeRpc<TResult>(target, method, params, options)
  }
  return { ...base, callRuntimeRpc }
})

vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

vi.mock('@/store/index', async () => {
  const { createTestStore: makeStore } = await import('@/store/testing/app-store-test-fixture')
  return { useAppStore: makeStore() }
})

const { useAppStore: store } = await import('@/store/index')

const REPO = 'repo-1'
const WT = `${REPO}::/work/feature`
const GROUP_A = 'group-a'
const GROUP_B = 'group-b'

function singleLeaf(leafId: string) {
  return {
    root: { type: 'leaf' as const, leafId },
    activeLeafId: leafId,
    expandedLeafId: null,
    ptyIdsByLeafId: {}
  }
}

function makeTerminalTab(id: string, ordinal: number) {
  return {
    id,
    ptyId: null,
    worktreeId: WT,
    title: `Terminal ${ordinal}`,
    defaultTitle: `Terminal ${ordinal}`,
    customTitle: null,
    color: null,
    sortOrder: ordinal - 1,
    createdAt: ordinal
  }
}

function makeUnifiedTab(id: string, groupId: string, ordinal: number): Tab {
  return {
    id,
    entityId: id,
    groupId,
    worktreeId: WT,
    contentType: 'terminal',
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    label: `Terminal ${ordinal}`,
    customLabel: null,
    color: null,
    sortOrder: ordinal - 1,
    createdAt: ordinal
  }
}

function seedTwoGroupState(targetStore: ReturnType<typeof createTestStore>) {
  targetStore.setState(targetStore.getInitialState(), true)
  targetStore.setState({
    activeWorktreeId: WT,
    activeTabId: 't1',
    activeTabType: 'terminal',
    repos: [
      {
        id: REPO,
        path: '/work/repo',
        displayName: 'repo',
        badgeColor: '#000',
        addedAt: 0,
        executionHostId: 'local'
      }
    ],
    worktreesByRepo: {
      [REPO]: [makeWorktree({ id: WT, repoId: REPO, path: '/work/feature', hostId: 'local' })]
    },
    tabsByWorktree: {
      [WT]: [makeTerminalTab('t1', 1), makeTerminalTab('t2', 2), makeTerminalTab('t3', 3)]
    },
    unifiedTabsByWorktree: {
      [WT]: [
        makeUnifiedTab('t1', GROUP_A, 1),
        makeUnifiedTab('t2', GROUP_A, 2),
        makeUnifiedTab('t3', GROUP_B, 3)
      ]
    },
    groupsByWorktree: {
      [WT]: [
        {
          id: GROUP_A,
          worktreeId: WT,
          activeTabId: 't1',
          tabOrder: ['t1', 't2'],
          recentTabIds: ['t1']
        },
        {
          id: GROUP_B,
          worktreeId: WT,
          activeTabId: 't3',
          tabOrder: ['t3'],
          recentTabIds: ['t3']
        }
      ]
    },
    layoutByWorktree: {
      [WT]: {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.5,
        first: { type: 'leaf', groupId: GROUP_A },
        second: { type: 'leaf', groupId: GROUP_B }
      }
    },
    activeGroupIdByWorktree: { [WT]: GROUP_A },
    activeTabIdByWorktree: { [WT]: 't1' },
    activeTabTypeByWorktree: { [WT]: 'terminal' },
    terminalLayoutsByTabId: {
      t1: singleLeaf('11111111-1111-4111-8111-111111111111'),
      t2: singleLeaf('22222222-2222-4222-8222-222222222222'),
      t3: singleLeaf('33333333-3333-4333-8333-333333333333')
    }
  })
}

function normalizedWorkspaceEndState(targetStore: ReturnType<typeof createTestStore>) {
  const s = targetStore.getState()
  return {
    tabIds: (s.tabsByWorktree[WT] ?? [])
      .map((t) => ({ id: t.id, title: t.title }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    unified: (s.unifiedTabsByWorktree[WT] ?? [])
      .map((t) => ({
        id: t.id,
        groupId: t.groupId,
        contentType: t.contentType
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    groups: (s.groupsByWorktree[WT] ?? []).map((g) => ({
      id: g.id,
      activeTabId: g.activeTabId,
      tabOrder: g.tabOrder
    })),
    activeGroupId: s.activeGroupIdByWorktree[WT],
    activeTabId: s.activeTabId,
    activeTabIdByWorktree: s.activeTabIdByWorktree[WT],
    activeTabType: s.activeTabType,
    activeTabTypeByWorktree: s.activeTabTypeByWorktree[WT]
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve()
  }
}

function makeDragEvent(
  activeData: TabDragItemData,
  overData: TabDragItemData | TabPaneDropData | null,
  overRect = { left: 200, top: 0, width: 100, height: 32, right: 300, bottom: 32 }
) {
  return {
    activatorEvent: new PointerEvent('pointerdown'),
    active: {
      id: activeData.unifiedTabId,
      data: { current: activeData },
      rect: { current: { initial: null, translated: null } }
    },
    collisions: null,
    delta: { x: 200, y: 0 },
    over: overData
      ? {
          id: 'unifiedTabId' in overData ? overData.unifiedTabId : `pane:${overData.groupId}`,
          data: { current: overData },
          rect: overRect,
          disabled: false
        }
      : null
  }
}

function tabDragData(id: string, groupId: string, ordinal: number): TabDragItemData {
  return {
    kind: 'tab',
    unifiedTabId: id,
    visibleTabId: id,
    groupId,
    worktreeId: WT,
    tabType: 'terminal',
    label: `Terminal ${ordinal}`
  }
}

function dragStartEvent(activeData: TabDragItemData): DragStartEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal dnd-kit DragStartEvent fixture; useTabDragSplit reads only active.data.current.
  return makeDragEvent(activeData, null) as unknown as DragStartEvent
}

function dragMoveEvent(
  activeData: TabDragItemData,
  overData: TabDragItemData | TabPaneDropData | null
): DragMoveEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal dnd-kit DragMoveEvent fixture; useTabDragSplit reads only active/over/delta.
  return makeDragEvent(activeData, overData) as unknown as DragMoveEvent
}

function dragEndEvent(
  activeData: TabDragItemData,
  overData: TabDragItemData | TabPaneDropData | null
): DragEndEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal dnd-kit DragEndEvent fixture; commitTabDragDrop reads only active/over/rect.
  return makeDragEvent(activeData, overData) as unknown as DragEndEvent
}

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)('switch-on one commit per layout action', () => {
  let main: TabsDrawnFromMain | undefined
  let oracle: ReturnType<typeof installLayoutFrameApplyCheck> | undefined

  beforeEach(() => {
    mocks.emitStartingStatus = true
    resetPaneStartOwnersForTests()
    _resetLayoutFramePositionForTests()
    vi.stubGlobal(
      'window',
      Object.assign(globalThis.window, {
        api: {
          worktrees: { updateMeta: vi.fn() },
          ui: {
            set: vi.fn().mockResolvedValue(undefined),
            focusWindow: vi.fn().mockResolvedValue(undefined)
          }
        }
      })
    )
    oracle = installLayoutFrameApplyCheck()
  })

  afterEach(() => {
    cleanup()
    oracle?.uninstall()
    oracle = undefined
    main?.close()
    main = undefined
    provideLayoutFrameTerminalPanes({
      holdsTerminalPane: () => false,
      terminalTab: () => undefined
    })
    resetPaneStartOwnersForTests()
    _resetLayoutFramePositionForTests()
  })

  async function bootTwoGroupWorkspace(): Promise<void> {
    seedTwoGroupState(store)
    main = await drawTabsFromMain(store)
    oracle?.forgetBuilds()
  }

  function expectMatchesReference(apply: (ref: ReturnType<typeof createTestStore>) => void): void {
    const actualEndState = normalizedWorkspaceEndState(store)
    main?.close()
    main = undefined
    layoutApplyTestTransport.answerWith('accept')
    const reference = createTestStore()
    seedTwoGroupState(reference)
    apply(reference)
    expect(actualEndState).toEqual(normalizedWorkspaceEndState(reference))
  }

  describe('new tab', () => {
    it('commits once on main’s frame (including pane start status) and matches switch-off end state', async () => {
      await bootTwoGroupWorkspace()
      layoutApplyTestTransport.answerWith('pending')

      let storeWrites = 0
      const unsub = store.subscribe(() => {
        storeWrites += 1
      })

      // Mimic the rig / Cmd+T caller: createTab + setActiveTab.
      const created = store.getState().createTab(WT)
      store.getState().setActiveTab(created.id)

      // No early optimistic write and no drawn-tab hold ahead of main.
      expect(storeWrites).toBe(0)
      expect(store.getState().tabsByWorktree[WT]?.map((t) => t.id)).toEqual(['t1', 't2', 't3'])
      expect(isDrawnTabHeld(WT, created.id)).toBe(false)
      expect(isDrawnGroupLayoutHeld(WT)).toBe(false)

      // Main answers and streams both the new tab and its starting pane status in one task (one flush).
      layoutApplyTestTransport.answerWith('apply')
      layoutApplyTestTransport.answerPending()
      if (mocks.emitStartingStatus && mocks.lastCreated) {
        const { workspace, leafId } = mocks.lastCreated
        const startingFrame: WorkspaceLayoutChangeFrame = {
          type: 'records',
          epoch: 'layout-apply-test-epoch',
          seq: 100,
          workspaces: [
            {
              key: workspace,
              change: 'records',
              bindings: {
                set: [{ leafId, status: 'starting' }]
              }
            }
          ]
        }
        layoutApplyTestTransport.emitFrame(startingFrame)
      }
      await main!.settle()
      unsub()

      expect(storeWrites).toBe(1)
      expect(oracle?.failures).toEqual([])
      expect(store.getState().activeTabId).toBe(created.id)
      expect(store.getState().activeTabIdByWorktree[WT]).toBe(created.id)
      expect(store.getState().activeTabType).toBe('terminal')
      expect(store.getState().activeTabTypeByWorktree[WT]).toBe('terminal')
      expect(store.getState().activeGroupIdByWorktree[WT]).toBe(GROUP_A)
      const groupA = store.getState().groupsByWorktree[WT]?.find((g) => g.id === GROUP_A)
      expect(groupA?.activeTabId).toBe(created.id)
      expect(groupA?.tabOrder).toEqual(['t1', 't2', created.id])
      const createdLayout = store.getState().terminalLayoutsByTabId[created.id]
      expect(createdLayout?.root?.type).toBe('leaf')
      if (createdLayout?.root?.type === 'leaf') {
        expect(
          store.getState().terminalPaneStartsByPaneKey[
            makePaneKey(created.id, createdLayout.root.leafId)
          ]
        ).toEqual({ status: 'starting' })
      }

      // Compare end state against a local-only draw using the exact same tab id.
      expectMatchesReference((ref) => {
        ref.getState().createTab(WT, undefined, undefined, { id: created.id, drawLocally: true })
        ref.getState().setActiveTab(created.id)
      })
    })

    it('commits once for openNewTerminalTabInActiveWorkspace and split-with-new-terminal', async () => {
      await bootTwoGroupWorkspace()
      layoutApplyTestTransport.answerWith('pending')

      let storeWrites = 0
      const unsub = store.subscribe(() => {
        storeWrites += 1
      })

      await store.getState().openNewTerminalTabInActiveWorkspace(GROUP_A)
      expect(storeWrites).toBe(0)

      layoutApplyTestTransport.answerWith('apply')
      layoutApplyTestTransport.answerPending()
      await main!.settle()
      expect(storeWrites).toBe(1)

      // Split-with-new-terminal also commits once on main's frame (no separate setActiveTab write).
      storeWrites = 0
      layoutApplyTestTransport.answerWith('pending')
      const splitCreated = store.getState().createTab(WT, undefined, undefined, {
        split: { sourceGroupId: GROUP_A, splitDirection: 'right' }
      })
      expect(storeWrites).toBe(0)

      layoutApplyTestTransport.answerWith('apply')
      layoutApplyTestTransport.answerPending()
      await main!.settle()
      unsub()

      expect(storeWrites).toBe(1)
      expect(store.getState().activeTabId).toBe(splitCreated.id)
      expect(store.getState().groupsByWorktree[WT]).toHaveLength(3)
      expect(oracle?.failures).toEqual([])
    })

    it('assigns sequential ordinals on rapid double createTab and activates the second tab', async () => {
      await bootTwoGroupWorkspace()
      layoutApplyTestTransport.answerWith('pending')

      const first = store.getState().createTab(WT)
      const second = store.getState().createTab(WT)
      expect(store.getState().tabsByWorktree[WT]).toHaveLength(3)

      layoutApplyTestTransport.answerWith('apply')
      layoutApplyTestTransport.answerPending()
      await main!.settle()

      const tabs = store.getState().tabsByWorktree[WT] ?? []
      expect(tabs.find((t) => t.id === first.id)?.title).toBe('Terminal 4')
      expect(tabs.find((t) => t.id === second.id)?.title).toBe('Terminal 5')
      expect(store.getState().activeTabId).toBe(second.id)
      expect(oracle?.failures).toEqual([])
    })

    it('does not steal focus when the user switches tabs before main’s new-tab frame arrives', async () => {
      await bootTwoGroupWorkspace()
      layoutApplyTestTransport.answerWith('pending')

      const created = store.getState().createTab(WT)
      store.getState().setActiveTab('t2')

      layoutApplyTestTransport.answerWith('apply')
      layoutApplyTestTransport.answerPending()
      await main!.settle()

      expect(store.getState().tabsByWorktree[WT]?.some((t) => t.id === created.id)).toBe(true)
      expect(store.getState().activeTabId).toBe('t2')
      expect(oracle?.failures).toEqual([])
    })

    it('routes immediate setTabCustomTitle and setTabColor on an in-flight main-first tab', async () => {
      await bootTwoGroupWorkspace()
      layoutApplyTestTransport.answerWith('pending')

      const created = store.getState().createTab(WT, undefined, undefined, { activate: false })
      store.getState().setTabCustomTitle(created.id, 'Go')
      store.getState().setTabColor(created.id, 'red')

      layoutApplyTestTransport.answerWith('apply')
      layoutApplyTestTransport.answerPending()
      await main!.settle()
      await flushMicrotasks()
      await main!.settle()

      const unified = store
        .getState()
        .unifiedTabsByWorktree[WT]?.find((entry) => entry.id === created.id)
      expect(unified?.customLabel).toBe('Go')
      expect(unified?.color).toBe('red')
      expect(store.getState().activeTabId).toBe('t1')
      expect(oracle?.failures).toEqual([])
    })

    it('keeps focus on an already-active tab when activateTab is called right after createTab', async () => {
      await bootTwoGroupWorkspace()
      layoutApplyTestTransport.answerWith('pending')

      const created = store.getState().createTab(WT)
      store.getState().activateTab('t1')

      layoutApplyTestTransport.answerWith('apply')
      layoutApplyTestTransport.answerPending()
      await main!.settle()

      expect(store.getState().tabsByWorktree[WT]?.some((t) => t.id === created.id)).toBe(true)
      expect(store.getState().activeTabId).toBe('t1')
      expect(store.getState().activeGroupIdByWorktree[WT]).toBe(GROUP_A)
      expect(oracle?.failures).toEqual([])
    })

    it('activates an in-flight createTab({ activate: false }) when activateTab is called for it', async () => {
      await bootTwoGroupWorkspace()
      layoutApplyTestTransport.answerWith('pending')

      const created = store.getState().createTab(WT, undefined, undefined, { activate: false })
      store.getState().activateTab(created.id)

      layoutApplyTestTransport.answerWith('apply')
      layoutApplyTestTransport.answerPending()
      await main!.settle()

      expect(store.getState().activeTabId).toBe(created.id)
      expect(store.getState().activeTabIdByWorktree[WT]).toBe(created.id)
      expect(oracle?.failures).toEqual([])
    })

    it('routes closeTab on an in-flight main-first tab so cleanup leaves no orphan in main', async () => {
      await bootTwoGroupWorkspace()
      layoutApplyTestTransport.answerWith('pending')

      const created = store.getState().createTab(WT, undefined, undefined, { activate: false })
      // Mimic OnboardingInlineCommandTerminal cleanup running before main's create frame lands.
      store.getState().closeTab(created.id, { recordInteraction: false, reason: 'cleanup' })

      layoutApplyTestTransport.answerWith('apply')
      layoutApplyTestTransport.answerPending()
      await main!.settle()
      await flushMicrotasks()
      await main!.settle()

      expect(store.getState().tabsByWorktree[WT]?.map((t) => t.id)).toEqual(['t1', 't2', 't3'])
      expect(store.getState().unifiedTabsByWorktree[WT]?.some((t) => t.id === created.id)).toBe(
        false
      )
      expect(
        layoutApplyTestTransport.sent.some(
          (command) => command.type === 'closeTabs' && command.tabIds.includes(created.id)
        )
      ).toBe(true)
      expect(oracle?.failures).toEqual([])
    })

    it('preserves immediate rename and color when main-first create is not sent and falls back locally', async () => {
      await bootTwoGroupWorkspace()
      // Unroutable paired-server workspace: split create calls createTerminalTabInLayoutOwner,
      // sendLayoutApply returns false, and createTab draws locally right away.
      const serverRepo = 'repo-server'
      const serverWt = `${serverRepo}::/work/remote`
      store.setState((s) => ({
        repos: [
          ...s.repos,
          {
            id: serverRepo,
            path: '/work/remote-repo',
            displayName: 'remote-repo',
            badgeColor: '#000',
            addedAt: 0,
            executionHostId: 'runtime:env-missing'
          }
        ],
        worktreesByRepo: {
          ...s.worktreesByRepo,
          [serverRepo]: [
            makeWorktree({
              id: serverWt,
              repoId: serverRepo,
              path: '/work/remote',
              hostId: 'runtime:env-missing'
            })
          ]
        },
        groupsByWorktree: {
          ...s.groupsByWorktree,
          [serverWt]: [
            {
              id: 'server-group-a',
              worktreeId: serverWt,
              activeTabId: null,
              tabOrder: [],
              recentTabIds: []
            }
          ]
        },
        layoutByWorktree: {
          ...s.layoutByWorktree,
          [serverWt]: { type: 'leaf', groupId: 'server-group-a' }
        },
        activeGroupIdByWorktree: {
          ...s.activeGroupIdByWorktree,
          [serverWt]: 'server-group-a'
        }
      }))

      const created = store.getState().createTab(serverWt, undefined, undefined, {
        split: { sourceGroupId: 'server-group-a', splitDirection: 'right' }
      })
      store.getState().setTabCustomTitle(created.id, 'Server Rename')
      store.getState().setTabColor(created.id, 'blue')
      await flushMicrotasks()

      const unified = store
        .getState()
        .unifiedTabsByWorktree[serverWt]?.find((entry) => entry.id === created.id)
      expect(unified?.customLabel).toBe('Server Rename')
      expect(unified?.color).toBe('blue')
    })
  })

  describe('move tab (held drag-end)', () => {
    function mountDragHarness() {
      let api!: ReturnType<typeof useTabDragSplit>
      let commits = 0

      function Harness(): React.JSX.Element {
        const drag = useTabDragSplit({ worktreeId: WT, enabled: true })
        const groups = store((s) => s.groupsByWorktree[WT])
        const activeGroupId = store((s) => s.activeGroupIdByWorktree[WT])
        const activeTabId = store((s) => s.activeTabId)
        api = drag
        return (
          <div
            ref={drag.setDragRootNode}
            data-drag-active={String(drag.activeDrag !== null)}
            data-active-group={activeGroupId ?? ''}
            data-active-tab={activeTabId ?? ''}
            data-groups={groups
              ?.map((g) => `${g.id}:${g.tabOrder.join(',')}:${g.activeTabId}`)
              .join('|')}
          />
        )
      }

      render(
        <Profiler
          id="drag-harness"
          onRender={() => {
            commits += 1
          }}
        >
          <Harness />
        </Profiler>
      )

      return {
        get api() {
          return api
        },
        get commits() {
          return commits
        },
        resetCommits() {
          commits = 0
        }
      }
    }

    /** Mirror @dnd-kit/core's createHandler(DragEnd): await cancelDrop, then batch onDragEnd. */
    async function dispatchDndPointerUp(
      harness: ReturnType<typeof mountDragHarness>,
      event: DragEndEvent
    ): Promise<void> {
      const shouldCancel = harness.api.cancelDrop
        ? await Promise.resolve(harness.api.cancelDrop(event))
        : false
      unstable_batchedUpdates(() => {
        if (shouldCancel) {
          harness.api.onDragCancel()
        } else {
          harness.api.onDragEnd(event)
        }
      })
    }

    it('holds drag-end until main’s move frame flushes: one store write, one React commit, identical end state', async () => {
      await bootTwoGroupWorkspace()
      const harness = mountDragHarness()
      const draggedTab = tabDragData('t2', GROUP_A, 2)
      const paneB: TabPaneDropData = { kind: 'pane-body', groupId: GROUP_B, worktreeId: WT }
      const tabB = tabDragData('t3', GROUP_B, 3)

      // Start drag of non-active tab t2 and hover over Group B's pane body so previewDragActiveTab mutates the store.
      act(() => {
        harness.api.onDragStart(dragStartEvent(draggedTab))
      })
      act(() => {
        harness.api.onDragMove(dragMoveEvent(draggedTab, paneB))
      })
      expect(store.getState().activeGroupIdByWorktree[WT]).toBe(GROUP_B)
      expect(store.getState().activeTabId).toBe('t3')
      expect(harness.api.activeDrag?.unifiedTabId).toBe('t2')

      // Drop onto Group B's tab strip (right of t3) while main's reply is still in flight.
      recordTabDragPointer({ x: 290, y: 16 })
      layoutApplyTestTransport.answerWith('pending')

      let storeWrites = 0
      const unsub = store.subscribe(() => {
        storeWrites += 1
      })
      harness.resetCommits()

      const dropEvent = dragEndEvent(draggedTab, tabB)
      const pointerUpPromise = dispatchDndPointerUp(harness, dropEvent)
      await flushMicrotasks()

      // Pointerup itself did zero store writes and zero React commits while waiting for main's frame.
      expect(storeWrites).toBe(0)
      expect(harness.commits).toBe(0)
      expect(hasHeldDragEnds()).toBe(true)

      // Main commits moveTab and streams the frame.
      await act(async () => {
        layoutApplyTestTransport.answerWith('apply')
        layoutApplyTestTransport.answerPending()
        await main!.settle()
        await pointerUpPromise
      })
      unsub()

      expect(storeWrites).toBe(1)
      expect(harness.commits).toBe(1)
      expect(hasHeldDragEnds()).toBe(false)
      expect(harness.api.activeDrag).toBeNull()
      expect(oracle?.failures).toEqual([])

      // Compare end state against switch-off (dropUnifiedTab + restoreSourceGroupActiveTabAfterDrop).
      expectMatchesReference((ref) =>
        ref.getState().dropUnifiedTab('t2', { groupId: GROUP_B, index: 1 })
      )
    })

    it('holds drag-end for same-group reorder and restores hover-preview state in one store write', async () => {
      await bootTwoGroupWorkspace()
      const harness = mountDragHarness()
      const draggedTab = tabDragData('t2', GROUP_A, 2)
      const paneB: TabPaneDropData = { kind: 'pane-body', groupId: GROUP_B, worktreeId: WT }
      const tabA1 = tabDragData('t1', GROUP_A, 1)

      act(() => {
        harness.api.onDragStart(dragStartEvent(draggedTab))
      })
      // Hover Group B first so activeGroupIdByWorktree mutates to GROUP_B, then drop back into GROUP_A left of t1.
      act(() => {
        harness.api.onDragMove(dragMoveEvent(draggedTab, paneB))
      })
      expect(store.getState().activeGroupIdByWorktree[WT]).toBe(GROUP_B)

      recordTabDragPointer({ x: 210, y: 16 })
      layoutApplyTestTransport.answerWith('pending')
      let storeWrites = 0
      const unsub = store.subscribe(() => {
        storeWrites += 1
      })
      harness.resetCommits()

      const pointerUpPromise = dispatchDndPointerUp(harness, dragEndEvent(draggedTab, tabA1))
      await flushMicrotasks()
      expect(storeWrites).toBe(0)
      expect(harness.commits).toBe(0)

      await act(async () => {
        layoutApplyTestTransport.answerWith('apply')
        layoutApplyTestTransport.answerPending()
        await main!.settle()
        await pointerUpPromise
      })
      unsub()

      expect(storeWrites).toBe(1)
      expect(harness.commits).toBe(1)
      expect(
        store.getState().groupsByWorktree[WT]?.find((g) => g.id === GROUP_A)?.tabOrder
      ).toEqual(['t2', 't1'])
      expect(store.getState().activeGroupIdByWorktree[WT]).toBe(GROUP_A)
      expect(store.getState().activeTabId).toBe('t1')
      expect(oracle?.failures).toEqual([])
    })

    it('restores pre-drag state and clears drag UI cleanly when main refuses the drop', async () => {
      await bootTwoGroupWorkspace()
      const harness = mountDragHarness()
      const draggedTab = tabDragData('t2', GROUP_A, 2)
      const paneB: TabPaneDropData = { kind: 'pane-body', groupId: GROUP_B, worktreeId: WT }

      act(() => {
        harness.api.onDragStart(dragStartEvent(draggedTab))
        harness.api.onDragMove(dragMoveEvent(draggedTab, paneB))
      })
      expect(store.getState().activeGroupIdByWorktree[WT]).toBe(GROUP_B)

      layoutApplyTestTransport.answerWith('pending')
      const pointerUpPromise = dispatchDndPointerUp(harness, dragEndEvent(draggedTab, paneB))
      await flushMicrotasks()
      expect(hasHeldDragEnds()).toBe(true)

      await act(async () => {
        layoutApplyTestTransport.answerPending({ ok: false, code: 'tab_not_found' })
        await main!.settle()
        await pointerUpPromise
      })

      expect(hasHeldDragEnds()).toBe(false)
      expect(harness.api.activeDrag).toBeNull()
      expect(store.getState().activeGroupIdByWorktree[WT]).toBe(GROUP_A)
      expect(store.getState().activeTabId).toBe('t1')
      expect(
        store.getState().groupsByWorktree[WT]?.find((g) => g.id === GROUP_A)?.tabOrder
      ).toEqual(['t1', 't2'])
    })

    it('does not overwrite a user selection made before main’s move frame arrives', async () => {
      await bootTwoGroupWorkspace()
      const harness = mountDragHarness()
      const draggedTab = tabDragData('t2', GROUP_A, 2)
      const paneB: TabPaneDropData = { kind: 'pane-body', groupId: GROUP_B, worktreeId: WT }

      act(() => {
        harness.api.onDragStart(dragStartEvent(draggedTab))
        harness.api.onDragMove(dragMoveEvent(draggedTab, paneB))
      })

      layoutApplyTestTransport.answerWith('pending')
      const pointerUpPromise = dispatchDndPointerUp(harness, dragEndEvent(draggedTab, paneB))
      await flushMicrotasks()

      // User explicitly clicks t1 in Group A before main's move frame lands.
      act(() => {
        store.getState().setActiveTab('t1')
      })

      await act(async () => {
        layoutApplyTestTransport.answerWith('apply')
        layoutApplyTestTransport.answerPending()
        await main!.settle()
        await pointerUpPromise
      })

      // Move still landed in Group B, and focus stayed on t1 in Group A.
      expect(
        store.getState().groupsByWorktree[WT]?.find((g) => g.id === GROUP_B)?.tabOrder
      ).toEqual(['t3', 't2'])
      expect(store.getState().activeGroupIdByWorktree[WT]).toBe(GROUP_A)
      expect(store.getState().activeTabId).toBe('t1')
      expect(oracle?.failures).toEqual([])
    })

    it('moving the active tab of Group A commits once and promotes remaining tab in Group A identically to switch-off', async () => {
      await bootTwoGroupWorkspace()
      const harness = mountDragHarness()
      const draggedTab = tabDragData('t1', GROUP_A, 1)
      const paneB: TabPaneDropData = { kind: 'pane-body', groupId: GROUP_B, worktreeId: WT }

      act(() => {
        harness.api.onDragStart(dragStartEvent(draggedTab))
        harness.api.onDragMove(dragMoveEvent(draggedTab, paneB))
      })
      expect(store.getState().activeGroupIdByWorktree[WT]).toBe(GROUP_B)

      layoutApplyTestTransport.answerWith('pending')
      let storeWrites = 0
      const unsub = store.subscribe(() => {
        storeWrites += 1
      })
      harness.resetCommits()

      const pointerUpPromise = dispatchDndPointerUp(harness, dragEndEvent(draggedTab, paneB))
      await flushMicrotasks()
      expect(storeWrites).toBe(0)
      expect(harness.commits).toBe(0)

      await act(async () => {
        layoutApplyTestTransport.answerWith('apply')
        layoutApplyTestTransport.answerPending()
        await main!.settle()
        await pointerUpPromise
      })
      unsub()

      expect(storeWrites).toBe(1)
      expect(harness.commits).toBe(1)
      expect(oracle?.failures).toEqual([])

      expectMatchesReference((ref) => ref.getState().dropUnifiedTab('t1', { groupId: GROUP_B }))
    })
  })
})
