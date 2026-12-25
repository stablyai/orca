// Stress tests for main-first tab reorder interleaved with pane splits, disconnects, and paired edits.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type {
  PublishedTab,
  PublishedWorkspaceLayout
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutChangeFrame } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { TerminalPaneLayoutNode } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { collectLeafIds } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import { _resetLayoutFramePositionForTests } from '../frames/layout-frame-position'
import type { RuntimeLayoutStreamStatus } from '../frames/runtime-layout-client'
import { isDrawnTabHeld } from './layout-owner-drawn-tab-holds'

const WT = 'repo-1::/work/feature'
const GROUP = 'group-1'
const TAB_1 = 'tab-1'
const TAB_2 = 'tab-2'
const LEAF_1 = '11111111-1111-4111-8111-111111111111'
const LEAF_2 = '22222222-2222-4222-8222-222222222222'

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
  target: unknown
  method: string
  params: Record<string, unknown>
  reply: Deferred<unknown>
}

type FakeLocalStream = {
  onFrame: (frame: WorkspaceLayoutChangeFrame) => void
  onStatus: (status: RuntimeLayoutStreamStatus) => void
  onPosition?: (seq: number) => void
  closed: boolean
}

const mocks = vi.hoisted((): { rpcs: PendingRpc[]; stream: FakeLocalStream | null } => ({
  rpcs: [],
  stream: null
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (target: unknown, method: string, params?: Record<string, unknown>) => {
    const reply = deferred<unknown>()
    mocks.rpcs.push({ target, method, params: params ?? {}, reply })
    return reply.promise
  }
}))

vi.mock('../frames/runtime-layout-client', () => ({
  subscribeRuntimeLayout: (
    _target: unknown,
    _filter: unknown,
    onFrame: (frame: WorkspaceLayoutChangeFrame) => void,
    onStatus: (status: RuntimeLayoutStreamStatus) => void,
    onPosition?: (seq: number) => void
  ) => {
    const entry: FakeLocalStream = { onFrame, onStatus, onPosition, closed: false }
    mocks.stream = entry
    return {
      close: () => {
        entry.closed = true
      }
    }
  }
}))

vi.mock('@/store/index', async () => {
  const { createTestStore } = await import('@/store/testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})

const { useAppStore: store } = await import('@/store/index')
const { openWorkspaceLayoutFrameSync } = await import('../frames/workspace-layout-frame-sync')

function leafNode(leafId: string): TerminalPaneLayoutNode {
  return { type: 'leaf', leafId }
}

function publishedTerminalTab(
  id: string,
  root: TerminalPaneLayoutNode,
  ptys: Record<string, string | undefined> = {},
  overrides: Partial<PublishedTab> = {}
): PublishedTab {
  const leaves = collectLeafIds(root)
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
      root,
      panes: leaves.map((leafId) => ({
        leafId,
        ...(ptys[leafId] ? { ptyId: ptys[leafId] } : {})
      }))
    },
    ...overrides
  }
}

function publishedWorkspace(
  tabs: PublishedTab[],
  tabOrder: string[] = tabs.map((t) => t.id)
): PublishedWorkspaceLayout {
  return {
    worktreeId: WT,
    groups: [{ id: GROUP, tabIds: tabOrder }],
    groupLayout: { type: 'leaf', groupId: GROUP },
    tabs,
    editorFiles: [],
    browserTabs: []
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

describe('main-first tab reorder stress', () => {
  let sync: ReturnType<typeof openWorkspaceLayoutFrameSync> | null = null

  beforeEach(() => {
    mocks.rpcs.length = 0
    mocks.stream = null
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
    vi.unstubAllGlobals()
    _resetLayoutFramePositionForTests()
  })

  async function bootWithTwoTabs(epoch = 'epoch-1') {
    store.setState({ groupsByWorktree: { [WT]: [] } })
    sync = openWorkspaceLayoutFrameSync(store)
    sync.start()
    const t1 = publishedTerminalTab(TAB_1, leafNode(LEAF_1), { [LEAF_1]: 'pty-1' })
    const t2 = publishedTerminalTab(TAB_2, leafNode(LEAF_2), { [LEAF_2]: 'pty-2' })
    sendFrame({
      type: 'snapshot',
      epoch,
      seq: 1,
      workspaces: [{ key: WT, layout: publishedWorkspace([t1, t2]) }]
    })
    await flush()
  }

  it('disconnect and new epoch mid-reorder before moveTab replies draws the new snapshot cleanly', async () => {
    await bootWithTwoTabs('epoch-1')
    store.getState().reorderUnifiedTabs(GROUP, [TAB_2, TAB_1])
    await flush()
    expect(isDrawnTabHeld(WT, TAB_1)).toBe(false)

    mocks.stream!.onStatus({ state: 'lost' })
    mocks.stream!.onStatus({ state: 'connecting' })
    const t1 = publishedTerminalTab(TAB_1, leafNode(LEAF_1), { [LEAF_1]: 'pty-1' })
    const t2 = publishedTerminalTab(TAB_2, leafNode(LEAF_2), { [LEAF_2]: 'pty-2' })
    sendFrame({
      type: 'snapshot',
      epoch: 'epoch-2',
      seq: 1,
      workspaces: [{ key: WT, layout: publishedWorkspace([t1, t2], [TAB_1, TAB_2]) }]
    })
    await flush()

    expect(isDrawnTabHeld(WT, TAB_1)).toBe(false)
    expect(isDrawnTabHeld(WT, TAB_2)).toBe(false)
    expect(store.getState().groupsByWorktree[WT]?.[0]?.tabOrder).toEqual([TAB_1, TAB_2])
  })

  it('paired client closing TAB_1 while reorder is pending never resurrects TAB_1', async () => {
    await bootWithTwoTabs()
    store.getState().reorderUnifiedTabs(GROUP, [TAB_2, TAB_1])
    await flush()

    const t2 = publishedTerminalTab(TAB_2, leafNode(LEAF_2), { [LEAF_2]: 'pty-2' })
    sendFrame({
      type: 'snapshot',
      epoch: 'epoch-1',
      seq: 2,
      workspaces: [{ key: WT, layout: publishedWorkspace([t2], [TAB_2]) }]
    })
    await flush()

    expect((store.getState().tabsByWorktree[WT] ?? []).map((t) => t.id)).toEqual([TAB_2])

    mocks.rpcs[0]!.reply.resolve({ ok: false, code: 'tab_not_found', frameSeq: 2 })
    await flush()

    expect((store.getState().tabsByWorktree[WT] ?? []).map((t) => t.id)).toEqual([TAB_2])
  })
})
