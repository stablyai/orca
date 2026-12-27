import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGlobalSettingsFixture } from '#shared/settings/global-settings-test-fixture'
import type { ShellOpenExternalTerminalResult } from '#shared/shell/opening/shell-open-types'
import { emptySplitGroup } from '@/store/slices/tabs/tabs-group-actions'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import type {
  PublishedTab,
  PublishedWorkspaceLayout
} from '../../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutChangeFrame } from '../../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { _resetLayoutFramePositionForTests } from '@/runtime/workspace-layout/frames/layout-frame-position'
import type { RuntimeLayoutStreamStatus } from '@/runtime/workspace-layout/frames/runtime-layout-client'
import { provideLayoutFrameTerminalPanes } from '@/runtime/workspace-layout/frames/layout-frame-terminal-panes'
import { isDrawnTabHeld } from '@/runtime/workspace-layout/intents/layout-owner-drawn-tab-holds'
import { resetPaneStartOwnersForTests } from './pane-start-owner'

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

describe('terminal tab creation across groups', () => {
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

  function startExternalLaunch(groupId?: string) {
    const request = deferred<ShellOpenExternalTerminalResult>()
    vi.stubGlobal('window', { api: { shell: { openInExternalTerminal: () => request.promise } } })
    store.setState({
      activeWorktreeId: WT,
      activeWorkspaceExecutionHostId: 'local',
      worktreesByRepo: {
        'repo-1': [
          makeWorktree({ id: WT, repoId: 'repo-1', hostId: 'local', path: '/work/feature' })
        ]
      },
      settings: createGlobalSettingsFixture({
        externalTerminalMode: 'external',
        externalTerminalCommand: 'kitty --directory {cwd}'
      })
    })
    const done = store.getState().openNewTerminalTabInActiveWorkspace(groupId, {
      allowExternalTerminal: true
    })
    return { request, done }
  }

  it('opens a rejected launch in the original group without taking back a later selection', async () => {
    store.setState({
      groupsByWorktree: { [WT]: [emptySplitGroup(WT, GROUP_1), emptySplitGroup(WT, 'group-2')] },
      activeGroupIdByWorktree: { [WT]: GROUP_1 }
    })
    const { request, done } = startExternalLaunch(GROUP_1)
    store.getState().createTab(WT, 'group-2', undefined, { id: 'tab-2' })
    request.reject(new Error('disconnected'))
    await done

    const state = store.getState()
    expect(state.unifiedTabsByWorktree[WT]?.map((tab) => tab.groupId)).toEqual(['group-2', GROUP_1])
    expect(state.activeGroupIdByWorktree[WT]).toBe('group-2')
    expect(state.activeTabId).toBe('tab-2')
  })

  it('does not redirect a failed launch into a group created while waiting', async () => {
    const { request, done } = startExternalLaunch()
    store.getState().ensureWorktreeRootGroup(WT)
    request.resolve({ ok: false, reason: 'launch-failed' })
    await done

    expect(store.getState().tabsByWorktree[WT] ?? []).toEqual([])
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
})
