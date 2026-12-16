import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { applyLayoutCommand } from '../../../../../../shared/workspace-layout/workspace-layout-commands'
import type {
  LayoutApplyReply,
  LayoutCommand,
  LayoutContext
} from '../../../../../../shared/workspace-layout/workspace-layout-command-types'
import { workspaceLayoutModelFromPublished } from '../../../../../../shared/workspace-layout/published-layout/workspace-layout-from-published'
import {
  publishWorkspaceLayout,
  type PublishedTab,
  type PublishedWorkspaceLayout
} from '../../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutChangeFrame } from '../../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { _resetLayoutFramePositionForTests } from '@/runtime/workspace-layout/frames/layout-frame-position'
import type { RuntimeLayoutStreamStatus } from '@/runtime/workspace-layout/frames/runtime-layout-client'
import { _resetPendingTabsForTests } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { provideServerLayoutApplyRoutes } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import { createServerLayoutFrameTranslator } from '@/runtime/workspace-layout/server/server-layout-frame-ids'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { captureEditorOpenLinkIntent } from '../tabs/editor-open-target-group'
import type { EditorOpenResult } from '../types/editor-open-link-intent'

const ENV_ID = 'env-paired-old'
const HOST_ID: ExecutionHostId = toRuntimeExecutionHostId(ENV_ID)
const REPO_ID = 'repo-1'
const WT = `${REPO_ID}::/srv/repo`
const GROUP_1 = 'group-1'
const TAB_1 = 'tab-1'
const LEAF_1 = '11111111-1111-4111-8111-111111111111'
const FILE_PATH = '/srv/repo/src/app.ts'

type PendingRpc = {
  method: string
  params: Record<string, unknown>
  resolve: (reply: LayoutApplyReply) => void
}

type FakeStream = {
  onFrame: (frame: WorkspaceLayoutChangeFrame) => void
  onStatus: (status: RuntimeLayoutStreamStatus) => void
  onPosition?: (seq: number) => void
}

const mocks = vi.hoisted((): { rpcs: PendingRpc[]; stream: FakeStream | null } => ({
  rpcs: [],
  stream: null
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (_target: unknown, method: string, params?: Record<string, unknown>) =>
    new Promise<LayoutApplyReply>((resolve) => {
      mocks.rpcs.push({ method, params: params ?? {}, resolve })
    })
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

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

function publishedTerminalTab(id: string, leafId: string): PublishedTab {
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
      defaultTitle: 'Terminal 1',
      root: { type: 'leaf', leafId },
      panes: [{ leafId, ptyId: 'pty-1' }]
    }
  }
}

function initialPublishedWorkspace(): PublishedWorkspaceLayout {
  return {
    worktreeId: WT,
    groups: [{ id: GROUP_1, tabIds: [TAB_1] }],
    groupLayout: { type: 'leaf', groupId: GROUP_1 },
    tabs: [publishedTerminalTab(TAB_1, LEAF_1)],
    editorFiles: [],
    browserTabs: []
  }
}

function sendFrame(seq: number, layout: PublishedWorkspaceLayout): void {
  if (!mocks.stream) {
    throw new Error('no layout stream')
  }
  mocks.stream.onFrame({
    type: 'snapshot',
    epoch: 'epoch-1',
    seq,
    workspaces: [{ key: WT, layout }]
  })
  mocks.stream.onPosition?.(seq)
}

function layoutContext(): LayoutContext {
  let id = 0
  let clock = 2000
  return {
    mintId: () => `minted-${++id}`,
    mintLeafId: () => `22222222-2222-4222-8222-${String(++id).padStart(12, '0')}`,
    now: () => (clock += 100)
  }
}

describe('file link split open layout invariants', () => {
  let sync: ReturnType<typeof openWorkspaceLayoutFrameSync> | null = null
  let stopRoutes: (() => void) | null = null

  beforeEach(() => {
    mocks.rpcs.length = 0
    mocks.stream = null
    _resetLayoutFramePositionForTests()
    _resetPendingTabsForTests()
    store.setState(store.getInitialState(), true)
  })

  afterEach(async () => {
    sync?.close()
    sync = null
    stopRoutes?.()
    stopRoutes = null
    _resetLayoutFramePositionForTests()
    _resetPendingTabsForTests()
    await flush()
  })

  async function bootPairedWorkspace(options: { frameDrawn: boolean }) {
    store.setState({
      activeWorktreeId: WT,
      repos: [
        {
          id: REPO_ID,
          path: '/srv/repo',
          displayName: 'repo',
          badgeColor: '#000000',
          addedAt: 0
        }
      ],
      worktreesByRepo: {
        [REPO_ID]: [
          makeWorktree({
            id: WT,
            repoId: REPO_ID,
            path: '/srv/repo',
            hostId: HOST_ID,
            runtimeOwnerEnvironmentId: ENV_ID
          })
        ]
      }
    })
    if (!options.frameDrawn) {
      store.getState().createUnifiedTab(WT, 'terminal', {
        id: TAB_1,
        entityId: TAB_1,
        executionHostId: HOST_ID,
        label: 'Terminal 1'
      })
      const groupId = store.getState().unifiedTabsByWorktree[WT]?.[0]?.groupId
      if (!groupId) {
        throw new Error('expected initial terminal tab group')
      }
      return { groupId, sourceTabId: TAB_1 }
    }
    const translator = createServerLayoutFrameTranslator(ENV_ID)
    const redraw = vi.fn()
    stopRoutes = provideServerLayoutApplyRoutes(ENV_ID, (worktreeId) =>
      worktreeId === WT
        ? {
            environmentId: ENV_ID,
            serverTabId: (id) => translator.serverTabId(WT, id),
            desktopTabId: (id) => translator.desktopTabId(WT, id),
            redraw,
            holdsEmptyGroups: false
          }
        : null
    )
    sync = openWorkspaceLayoutFrameSync(store, {
      target: { kind: 'environment', environmentId: ENV_ID },
      positionKey: ENV_ID,
      draws: () => (key) => key === WT,
      translate: (frame) => translator.translate(frame)
    })
    sync.start()
    sendFrame(1, initialPublishedWorkspace())
    await flush()
    return {
      groupId: GROUP_1,
      sourceTabId: store.getState().unifiedTabsByWorktree[WT]?.[0]?.id ?? TAB_1
    }
  }

  function watchEmptyGroups(): { observed: string[]; stop: () => void } {
    const observed: string[] = []
    const stop = store.subscribe((state) => {
      for (const group of state.groupsByWorktree[WT] ?? []) {
        if (group.tabOrder.length === 0) {
          observed.push(group.id)
        }
      }
    })
    return { observed, stop }
  }

  it('never draws an empty group on a paired host without layout.emptyGroups.v1 and keeps the new pane filled across frames', async () => {
    const { sourceTabId } = await bootPairedWorkspace({ frameDrawn: true })
    const watcher = watchEmptyGroups()
    const shown: (EditorOpenResult | null)[] = []

    const intent = captureEditorOpenLinkIntent(store.getState(), WT, sourceTabId)
    store.getState().openFileForLink(
      {
        filePath: FILE_PATH,
        relativePath: 'src/app.ts',
        worktreeId: WT,
        language: 'typescript',
        mode: 'edit',
        runtimeEnvironmentId: ENV_ID
      },
      { forceContentReload: true },
      intent,
      (result) => shown.push(result)
    )

    // Before the host answers, no split group is created in the window.
    expect(watcher.observed).toEqual([])
    expect(store.getState().groupsByWorktree[WT]?.map((g) => g.id)).toEqual([GROUP_1])
    expect(store.getState().layoutByWorktree[WT]).toEqual({ type: 'leaf', groupId: GROUP_1 })

    expect(mocks.rpcs).toHaveLength(1)
    expect(mocks.rpcs[0]?.method).toBe('layout.apply')
    const sentCommand = mocks.rpcs[0]?.params.command as LayoutCommand
    expect(sentCommand).toMatchObject({
      type: 'openEditorTab',
      workspace: WT,
      split: { besideGroupId: GROUP_1, direction: 'right' }
    })
    if (sentCommand.type !== 'openEditorTab' || !sentCommand.groupId || !sentCommand.tabId) {
      throw new Error('expected openEditorTab with groupId and tabId')
    }
    const newGroupId = sentCommand.groupId
    expect(newGroupId).not.toBe(GROUP_1)

    // Run the real layout-owner reducer (openInNewGroup -> openEditorTab) and publish its frame.
    const serverModel = workspaceLayoutModelFromPublished(LOCAL_EXECUTION_HOST_ID, {
      [WT]: initialPublishedWorkspace()
    })
    const applied = applyLayoutCommand(serverModel, sentCommand, layoutContext())
    expect(applied.ok).toBe(true)
    if (!applied.ok) {
      throw new Error(`unexpected refusal: ${applied.code}`)
    }
    const published = publishWorkspaceLayout(applied.model.workspaces[WT]!, LOCAL_EXECUTION_HOST_ID)

    sendFrame(2, published)
    mocks.rpcs[0]?.resolve({ ok: true, result: { tabId: sentCommand.tabId } })
    await flush()

    // Subsequent frame from the host must still show the new pane filled, never held empty.
    sendFrame(3, published)
    await flush()

    const groups = store.getState().groupsByWorktree[WT] ?? []
    expect(groups.map((g) => g.id)).toEqual([GROUP_1, newGroupId])
    expect(groups.find((g) => g.id === newGroupId)?.tabOrder).toEqual([sentCommand.tabId])
    expect(store.getState().activeGroupIdByWorktree[WT]).toBe(newGroupId)
    expect(shown).toEqual([
      {
        fileId: store.getState().openFiles[0]?.id,
        viewStateId: sentCommand.tabId,
        groupId: newGroupId
      }
    ])
    expect(watcher.observed).toEqual([])
    watcher.stop()
  })

  it('leaves layout unchanged and cleans up openFiles when the host refuses the split open', async () => {
    const { sourceTabId } = await bootPairedWorkspace({ frameDrawn: true })
    const watcher = watchEmptyGroups()
    const shown: (EditorOpenResult | null)[] = []

    const groupsBefore = store.getState().groupsByWorktree[WT]
    const layoutBefore = store.getState().layoutByWorktree[WT]
    const activeGroupBefore = store.getState().activeGroupIdByWorktree[WT]
    const tabsBefore = store.getState().unifiedTabsByWorktree[WT]

    const intent = captureEditorOpenLinkIntent(store.getState(), WT, sourceTabId)
    store.getState().openFileForLink(
      {
        filePath: FILE_PATH,
        relativePath: 'src/app.ts',
        worktreeId: WT,
        language: 'typescript',
        mode: 'edit',
        runtimeEnvironmentId: ENV_ID
      },
      { forceContentReload: true },
      intent,
      (result) => shown.push(result)
    )

    expect(mocks.rpcs).toHaveLength(1)
    mocks.rpcs[0]?.resolve({ ok: false, code: 'group_not_found' })
    await flush()

    expect(store.getState().groupsByWorktree[WT]).toEqual(groupsBefore)
    expect(store.getState().layoutByWorktree[WT]).toEqual(layoutBefore)
    expect(store.getState().activeGroupIdByWorktree[WT]).toBe(activeGroupBefore)
    expect(store.getState().unifiedTabsByWorktree[WT]).toEqual(tabsBefore)
    expect(store.getState().openFiles).toEqual([])
    expect(shown).toEqual([null])
    expect(watcher.observed).toEqual([])
    watcher.stop()
  })

  it('creates the split group and editor tab in one update on the local fallback path', async () => {
    const { groupId: sourceGroupId, sourceTabId } = await bootPairedWorkspace({ frameDrawn: false })
    const watcher = watchEmptyGroups()
    const shown: (EditorOpenResult | null)[] = []

    const intent = captureEditorOpenLinkIntent(store.getState(), WT, sourceTabId)
    store.getState().openFileForLink(
      {
        filePath: FILE_PATH,
        relativePath: 'src/app.ts',
        worktreeId: WT,
        language: 'typescript',
        mode: 'edit',
        runtimeEnvironmentId: ENV_ID
      },
      { forceContentReload: true },
      intent,
      (result) => shown.push(result)
    )

    const groups = store.getState().groupsByWorktree[WT] ?? []
    expect(groups).toHaveLength(2)
    const splitGroup = groups.find((g) => g.id !== sourceGroupId)
    expect(splitGroup?.tabOrder).toHaveLength(1)
    expect(store.getState().layoutByWorktree[WT]).toEqual({
      type: 'split',
      direction: 'horizontal',
      ratio: 0.5,
      first: { type: 'leaf', groupId: sourceGroupId },
      second: { type: 'leaf', groupId: splitGroup?.id }
    })
    expect(shown).toHaveLength(1)
    expect(shown[0]?.groupId).toBe(splitGroup?.id)
    expect(watcher.observed).toEqual([])
    watcher.stop()
  })
})
