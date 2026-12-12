import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'
import type {
  PublishedTab,
  PublishedWorkspaceLayout
} from '../../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutChangeFrame } from '../../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { _resetLayoutFramePositionForTests } from '@/runtime/workspace-layout/frames/layout-frame-position'
import type { RuntimeLayoutStreamStatus } from '@/runtime/workspace-layout/frames/runtime-layout-client'
import { provideLayoutFrameTerminalPanes } from '@/runtime/workspace-layout/frames/layout-frame-terminal-panes'
import {
  isDrawnGroupLayoutHeld,
  isDrawnTabHeld
} from '@/runtime/workspace-layout/intents/layout-owner-drawn-tab-holds'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { paneStartOwner, resetPaneStartOwnersForTests } from './pane-start-owner'

const WT = 'repo-1::/work/feature'
const GROUP_1 = 'group-1'
const TAB_1 = 'tab-1'
const LEAF_1 = '11111111-1111-4111-8111-111111111111'

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve()
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve()
  }
}

type PendingRpc = {
  method: string
  params: Record<string, unknown>
  reply: Deferred<unknown>
}

type FakeLocalStream = {
  onFrame: (frame: WorkspaceLayoutChangeFrame) => void
  onStatus: (status: RuntimeLayoutStreamStatus) => void
  onPosition?: (seq: number) => void
}

const mocks = vi.hoisted((): { rpcs: PendingRpc[]; stream: FakeLocalStream | null } => ({
  rpcs: [],
  stream: null
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (_target: unknown, method: string, params?: Record<string, unknown>) => {
    const reply = deferred<unknown>()
    mocks.rpcs.push({ method, params: params ?? {}, reply })
    return reply.promise
  }
}))

vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', () => ({
  subscribeRuntimeLayout: (
    _target: unknown,
    _filter: unknown,
    onFrame: (frame: WorkspaceLayoutChangeFrame) => void,
    onStatus: (status: RuntimeLayoutStreamStatus) => void,
    onPosition?: (seq: number) => void
  ) => {
    mocks.stream = { onFrame, onStatus, onPosition }
    return { close: () => {} }
  }
}))

vi.mock('@/store/index', async () => {
  const { createTestStore } = await import('@/store/testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})

const { useAppStore: store } = await import('@/store/index')
const { openWorkspaceLayoutFrameSync } =
  await import('@/runtime/workspace-layout/frames/workspace-layout-frame-sync')

function publishedTerminalTab(id: string, leafId: string, ptyId?: string): PublishedTab {
  return {
    id,
    kind: 'terminal',
    entityId: id,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    createdAt: 1000,
    customTitle: null,
    color: null,
    isPinned: false,
    terminal: {
      defaultTitle: id,
      root: { type: 'leaf', leafId },
      panes: [{ leafId, ...(ptyId ? { ptyId } : {}) }]
    }
  }
}

function sendFrame(frame: WorkspaceLayoutChangeFrame): void {
  if (!mocks.stream) {
    throw new Error('no stream')
  }
  mocks.stream.onFrame(frame)
  if ('seq' in frame && frame.seq !== undefined) {
    mocks.stream.onPosition?.(frame.seq)
  }
}

function readWindowTabCreateParams(params: Record<string, unknown>): {
  tabId: string
  leafId: string
  groupId: string
  split: unknown
} {
  const { tabId, leafId, windowTabCreate } = params
  if (
    typeof tabId !== 'string' ||
    typeof leafId !== 'string' ||
    typeof windowTabCreate !== 'object' ||
    windowTabCreate === null ||
    !('groupId' in windowTabCreate) ||
    typeof windowTabCreate.groupId !== 'string' ||
    !('split' in windowTabCreate)
  ) {
    throw new Error(`unexpected terminal.create params: ${JSON.stringify(params)}`)
  }
  return { tabId, leafId, groupId: windowTabCreate.groupId, split: windowTabCreate.split }
}

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)('split-with-new-terminal main-first', () => {
  let sync: ReturnType<typeof openWorkspaceLayoutFrameSync> | null = null

  beforeEach(() => {
    mocks.rpcs.length = 0
    mocks.stream = null
    resetPaneStartOwnersForTests()
    _resetLayoutFramePositionForTests()
    store.setState(store.getInitialState(), true)
    vi.stubGlobal('window', { api: {} })
  })

  afterEach(async () => {
    for (const rpc of mocks.rpcs) {
      rpc.reply.reject(new Error('test_cleanup'))
    }
    await flush()
    sync?.close()
    sync = null
    provideLayoutFrameTerminalPanes({
      holdsTerminalPane: () => false,
      terminalTab: () => undefined
    })
    resetPaneStartOwnersForTests()
    _resetLayoutFramePositionForTests()
    vi.unstubAllGlobals()
  })

  async function bootWorkspace() {
    store.setState({
      activeWorktreeId: WT,
      groupsByWorktree: { [WT]: [] }
    })
    sync = openWorkspaceLayoutFrameSync(store)
    provideLayoutFrameTerminalPanes(sync)
    sync.start()
    const initial: PublishedWorkspaceLayout = {
      worktreeId: WT,
      groups: [{ id: GROUP_1, tabIds: [TAB_1] }],
      groupLayout: { type: 'leaf', groupId: GROUP_1 },
      tabs: [publishedTerminalTab(TAB_1, LEAF_1, 'pty-1')],
      editorFiles: [],
      browserTabs: []
    }
    sendFrame({
      type: 'snapshot',
      epoch: 'epoch-1',
      seq: 1,
      workspaces: [{ key: WT, layout: initial }]
    })
    await flush()
  }

  it('draws from main’s frame with no hold and activates before main’s RPC finishes', async () => {
    await bootWorkspace()

    const created = store.getState().createTab(WT, undefined, undefined, {
      split: { sourceGroupId: GROUP_1, splitDirection: 'right' }
    })

    // Main-first: no local group/tab mutation and no drawn-tab hold before main's frame arrives.
    expect(store.getState().groupsByWorktree[WT]).toHaveLength(1)
    expect(store.getState().tabsByWorktree[WT]?.map((t) => t.id)).toEqual([TAB_1])
    expect(isDrawnTabHeld(WT, created.id)).toBe(false)
    expect(isDrawnGroupLayoutHeld(WT)).toBe(false)

    expect(mocks.rpcs).toHaveLength(1)
    expect(mocks.rpcs[0]!.method).toBe('terminal.create')
    const params = readWindowTabCreateParams(mocks.rpcs[0]!.params)
    expect(params.tabId).toBe(created.id)
    expect(params.split).toEqual({
      besideGroupId: GROUP_1,
      direction: 'right'
    })
    const newGroupId = params.groupId
    const paneKey = makePaneKey(created.id, params.leafId)
    expect(paneStartOwner(paneKey)).toBe('asking')

    // Main publishes its frame before its disk write + RPC reply complete.
    sendFrame({
      type: 'snapshot',
      epoch: 'epoch-1',
      seq: 2,
      workspaces: [
        {
          key: WT,
          layout: {
            worktreeId: WT,
            groups: [
              { id: GROUP_1, tabIds: [TAB_1] },
              { id: newGroupId, tabIds: [created.id] }
            ],
            groupLayout: {
              type: 'split',
              direction: 'horizontal',
              ratio: 0.5,
              first: { type: 'leaf', groupId: GROUP_1 },
              second: { type: 'leaf', groupId: newGroupId }
            },
            tabs: [
              publishedTerminalTab(TAB_1, LEAF_1, 'pty-1'),
              publishedTerminalTab(created.id, params.leafId, 'pty-2')
            ],
            editorFiles: [],
            browserTabs: []
          }
        }
      ]
    })
    await flush()

    // Activated on the frame before the RPC even replies.
    expect(store.getState().groupsByWorktree[WT]?.map((g) => g.id)).toEqual([GROUP_1, newGroupId])
    expect(store.getState().activeGroupIdByWorktree[WT]).toBe(newGroupId)
    expect(store.getState().activeTabId).toBe(created.id)
    expect(store.getState().activeTabIdByWorktree[WT]).toBe(created.id)

    mocks.rpcs[0]!.reply.resolve({ terminal: { ptyId: 'pty-2' }, frameSeq: 2 })
    await flush()
    expect(paneStartOwner(paneKey)).toBe('main')
  })

  it('does not steal focus when the user selects another tab before main’s split frame arrives', async () => {
    const TAB_2 = 'tab-2'
    const LEAF_2 = '22222222-2222-4222-8222-222222222222'
    store.setState({
      activeWorktreeId: WT,
      groupsByWorktree: { [WT]: [] }
    })
    sync = openWorkspaceLayoutFrameSync(store)
    provideLayoutFrameTerminalPanes(sync)
    sync.start()
    sendFrame({
      type: 'snapshot',
      epoch: 'epoch-1',
      seq: 1,
      workspaces: [
        {
          key: WT,
          layout: {
            worktreeId: WT,
            groups: [{ id: GROUP_1, tabIds: [TAB_1, TAB_2] }],
            groupLayout: { type: 'leaf', groupId: GROUP_1 },
            tabs: [
              publishedTerminalTab(TAB_1, LEAF_1, 'pty-1'),
              publishedTerminalTab(TAB_2, LEAF_2, 'pty-2')
            ],
            editorFiles: [],
            browserTabs: []
          }
        }
      ]
    })
    await flush()
    store.getState().setActiveTab(TAB_1)

    const created = store.getState().createTab(WT, undefined, undefined, {
      split: { sourceGroupId: GROUP_1, splitDirection: 'right' }
    })
    const params = readWindowTabCreateParams(mocks.rpcs[0]!.params)

    // User switches to TAB_2 before main's split frame arrives.
    store.getState().setActiveTab(TAB_2)

    sendFrame({
      type: 'snapshot',
      epoch: 'epoch-1',
      seq: 2,
      workspaces: [
        {
          key: WT,
          layout: {
            worktreeId: WT,
            groups: [
              { id: GROUP_1, tabIds: [TAB_1, TAB_2] },
              { id: params.groupId, tabIds: [created.id] }
            ],
            groupLayout: {
              type: 'split',
              direction: 'horizontal',
              ratio: 0.5,
              first: { type: 'leaf', groupId: GROUP_1 },
              second: { type: 'leaf', groupId: params.groupId }
            },
            tabs: [
              publishedTerminalTab(TAB_1, LEAF_1, 'pty-1'),
              publishedTerminalTab(TAB_2, LEAF_2, 'pty-2'),
              publishedTerminalTab(created.id, params.leafId, 'pty-3')
            ],
            editorFiles: [],
            browserTabs: []
          }
        }
      ]
    })
    await flush()

    expect(store.getState().groupsByWorktree[WT]?.map((g) => g.id)).toEqual([
      GROUP_1,
      params.groupId
    ])
    expect(store.getState().activeGroupIdByWorktree[WT]).toBe(GROUP_1)
    expect(store.getState().activeTabId).toBe(TAB_2)
  })

  it('leaves the store unchanged and clears the pane start latch on refusal', async () => {
    await bootWorkspace()

    const created = store.getState().createTab(WT, undefined, undefined, {
      split: { sourceGroupId: GROUP_1, splitDirection: 'right' }
    })
    const params = readWindowTabCreateParams(mocks.rpcs[0]!.params)
    const paneKey = makePaneKey(created.id, params.leafId)
    expect(paneStartOwner(paneKey)).toBe('asking')

    mocks.rpcs[0]!.reply.resolve({ refused: 'group_not_found', frameSeq: 1 })
    await flush()

    expect(store.getState().groupsByWorktree[WT]).toHaveLength(1)
    expect(store.getState().tabsByWorktree[WT]?.map((t) => t.id)).toEqual([TAB_1])
    expect(paneStartOwner(paneKey)).toBeUndefined()
  })

  it('closes the tab in main and holds it absent on split-create call_failed before its frame arrives', async () => {
    await bootWorkspace()

    // forceHostRuntime skips terminal.create and sends layout.apply directly, where rejection surfaces call_failed.
    const created = store.getState().createTab(WT, undefined, undefined, {
      forceHostRuntime: true,
      split: { sourceGroupId: GROUP_1, splitDirection: 'right' }
    })
    expect(mocks.rpcs).toHaveLength(1)
    expect(mocks.rpcs[0]!.method).toBe('layout.apply')
    const createCommand = mocks.rpcs[0]!.params.command
    if (
      typeof createCommand !== 'object' ||
      createCommand === null ||
      !('groupId' in createCommand) ||
      typeof createCommand.groupId !== 'string' ||
      !('leafId' in createCommand) ||
      typeof createCommand.leafId !== 'string'
    ) {
      throw new Error(`unexpected layout.apply command: ${JSON.stringify(createCommand)}`)
    }

    mocks.rpcs[0]!.reply.reject(new Error('rpc_mid_write_failure'))
    await flush()

    // call_failed sends closeTabs cleanup and holds the tab absent so a late create frame cannot mount it.
    expect(mocks.rpcs).toHaveLength(2)
    expect(mocks.rpcs[1]!.method).toBe('layout.apply')
    expect(mocks.rpcs[1]!.params).toEqual({
      command: {
        type: 'closeTabs',
        workspace: WT,
        tabIds: [created.id],
        recordClose: 'cleanup'
      }
    })
    expect(isDrawnTabHeld(WT, created.id)).toBe(true)

    // Even if main wrote the tab before the call threw and streams a late frame, the window keeps it absent.
    sendFrame({
      type: 'snapshot',
      epoch: 'epoch-1',
      seq: 2,
      workspaces: [
        {
          key: WT,
          layout: {
            worktreeId: WT,
            groups: [
              { id: GROUP_1, tabIds: [TAB_1] },
              { id: createCommand.groupId, tabIds: [created.id] }
            ],
            groupLayout: {
              type: 'split',
              direction: 'horizontal',
              ratio: 0.5,
              first: { type: 'leaf', groupId: GROUP_1 },
              second: { type: 'leaf', groupId: createCommand.groupId }
            },
            tabs: [
              publishedTerminalTab(TAB_1, LEAF_1, 'pty-1'),
              publishedTerminalTab(created.id, createCommand.leafId, 'pty-2')
            ],
            editorFiles: [],
            browserTabs: []
          }
        }
      ]
    })
    await flush()

    expect(store.getState().tabsByWorktree[WT]?.map((t) => t.id)).toEqual([TAB_1])
    expect(store.getState().groupsByWorktree[WT]?.map((g) => g.id)).toEqual([GROUP_1])
  })

  it('closes an already-framed split tab on call_failed so it never runs a second terminal', async () => {
    await bootWorkspace()

    const created = store.getState().createTab(WT, undefined, undefined, {
      forceHostRuntime: true,
      split: { sourceGroupId: GROUP_1, splitDirection: 'right' }
    })
    const createCommand = mocks.rpcs[0]!.params.command
    if (
      typeof createCommand !== 'object' ||
      createCommand === null ||
      !('groupId' in createCommand) ||
      typeof createCommand.groupId !== 'string' ||
      !('leafId' in createCommand) ||
      typeof createCommand.leafId !== 'string'
    ) {
      throw new Error(`unexpected layout.apply command: ${JSON.stringify(createCommand)}`)
    }

    // Main's frame draws the split tab before the RPC fails.
    sendFrame({
      type: 'snapshot',
      epoch: 'epoch-1',
      seq: 2,
      workspaces: [
        {
          key: WT,
          layout: {
            worktreeId: WT,
            groups: [
              { id: GROUP_1, tabIds: [TAB_1] },
              { id: createCommand.groupId, tabIds: [created.id] }
            ],
            groupLayout: {
              type: 'split',
              direction: 'horizontal',
              ratio: 0.5,
              first: { type: 'leaf', groupId: GROUP_1 },
              second: { type: 'leaf', groupId: createCommand.groupId }
            },
            tabs: [
              publishedTerminalTab(TAB_1, LEAF_1, 'pty-1'),
              publishedTerminalTab(created.id, createCommand.leafId, 'pty-2')
            ],
            editorFiles: [],
            browserTabs: []
          }
        }
      ]
    })
    await flush()
    expect(store.getState().tabsByWorktree[WT]?.map((t) => t.id)).toEqual([TAB_1, created.id])

    mocks.rpcs[0]!.reply.reject(new Error('rpc_mid_write_failure'))
    await flush()

    expect(store.getState().tabsByWorktree[WT]?.map((t) => t.id)).toEqual([TAB_1])
    expect(mocks.rpcs).toHaveLength(2)
    expect(mocks.rpcs[1]!.params).toEqual({
      command: {
        type: 'closeTabs',
        workspace: WT,
        tabIds: [created.id],
        recordClose: 'cleanup'
      }
    })
  })

  it('falls back to local split creation under the same tab id on twin host_not_owned', async () => {
    await bootWorkspace()
    store.setState({
      repos: [
        {
          id: 'repo-1',
          path: '/work/repo',
          displayName: 'repo',
          badgeColor: '#000',
          addedAt: 0,
          executionHostId: 'local'
        },
        {
          id: 'repo-1',
          path: '/work/repo',
          displayName: 'repo',
          badgeColor: '#000',
          addedAt: 0,
          connectionId: 'env-1',
          executionHostId: 'runtime:env-1'
        }
      ],
      worktreesByRepo: {
        'repo-1': [
          makeWorktree({ id: WT, repoId: 'repo-1', path: '/work/feature', hostId: 'local' }),
          makeWorktree({
            id: WT,
            repoId: 'repo-1',
            path: '/work/feature',
            hostId: 'runtime:env-1',
            runtimeOwnerEnvironmentId: 'env-1'
          })
        ]
      }
    })

    const created = store.getState().createTab(WT, undefined, undefined, {
      split: { sourceGroupId: GROUP_1, splitDirection: 'right' }
    })
    expect(store.getState().groupsByWorktree[WT]).toHaveLength(1)
    expect(mocks.rpcs).toHaveLength(1)
    const rpc = mocks.rpcs[0]!
    if (rpc.method === 'terminal.create') {
      rpc.reply.resolve({ refused: 'host_not_owned', frameSeq: 1 })
    } else {
      rpc.reply.resolve({ ok: false, code: 'host_not_owned', frameSeq: 1 })
    }
    await flush()

    expect(store.getState().groupsByWorktree[WT]).toHaveLength(2)
    expect(store.getState().tabsByWorktree[WT]?.map((t) => t.id)).toEqual([TAB_1, created.id])
    expect(store.getState().activeTabId).toBe(created.id)
  })
})
