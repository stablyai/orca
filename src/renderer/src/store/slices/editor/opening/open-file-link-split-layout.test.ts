import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { workspaceLayoutModelFromPublished } from '../../../../../../shared/workspace-layout/published-layout/workspace-layout-from-published'
import type { PublishedWorkspaceLayout } from '../../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { _resetLayoutFramePositionForTests } from '@/runtime/workspace-layout/frames/layout-frame-position'
import { _resetPendingTabsForTests } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { provideServerLayoutApplyRoutes } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import { createServerLayoutFrameTranslator } from '@/runtime/workspace-layout/server/server-layout-frame-ids'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import {
  layoutSnapshotFrame,
  publishedLayoutsOf
} from '@/runtime/workspace-layout/testing/main-loaded-layout-frames.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { captureEditorOpenLinkIntent } from '../tabs/editor-open-target-group'
import type { EditorOpenResult } from '../types/editor-open-link-intent'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => {
  const { runtimeRpcClientWithLayoutApply } =
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  const wrapped = runtimeRpcClientWithLayoutApply(await importOriginal())
  return {
    ...wrapped,
    callRuntimeRpc: ((target, method, params, options) =>
      wrapped.callRuntimeRpc(
        method === 'layout.apply' ? { kind: 'local' } : target,
        method,
        params,
        options
      )) as typeof wrapped.callRuntimeRpc
  }
})

vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) => {
  const { runtimeLayoutClientWithTestFrames } =
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  const wrapped = runtimeLayoutClientWithTestFrames(await importOriginal())
  return {
    ...wrapped,
    subscribeRuntimeLayout: ((_target, params, onFrame, onStatus, onPosition) =>
      wrapped.subscribeRuntimeLayout(
        { kind: 'local' },
        params,
        onFrame,
        onStatus,
        onPosition
      )) as typeof wrapped.subscribeRuntimeLayout
  }
})

vi.mock('@/store/index', async () => {
  const { createTestStore } = await import('@/store/testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})

const { useAppStore: store } = await import('@/store/index')
const { openWorkspaceLayoutFrameSync } =
  await import('@/runtime/workspace-layout/frames/workspace-layout-frame-sync')

const ENV_ID = 'env-paired-old'
const HOST_ID: ExecutionHostId = toRuntimeExecutionHostId(ENV_ID)
const REPO_ID = 'repo-1'
const WT = `${REPO_ID}::/srv/repo`
const LOCAL_WT = `${REPO_ID}::/local/repo`
const GROUP_1 = 'group-1'
const TAB_1 = 'tab-1'
const LEAF_1 = '11111111-1111-4111-8111-111111111111'

function initialLayout(worktreeId: string): PublishedWorkspaceLayout {
  return {
    worktreeId,
    groups: [{ id: GROUP_1, tabIds: [TAB_1] }],
    groupLayout: { type: 'leaf', groupId: GROUP_1 },
    tabs: [
      {
        id: TAB_1,
        kind: 'terminal',
        entityId: TAB_1,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        createdAt: 1000,
        customTitle: null,
        color: null,
        isPinned: false,
        terminal: {
          defaultTitle: 'Terminal 1',
          root: { type: 'leaf', leafId: LEAF_1 },
          panes: [{ leafId: LEAF_1, ptyId: 'pty-1' }]
        }
      }
    ],
    editorFiles: [],
    browserTabs: []
  }
}

describe('file link split open layout invariants', () => {
  let sync: ReturnType<typeof openWorkspaceLayoutFrameSync> | null = null
  let stopRoutes: (() => void) | null = null
  let stopWatch: (() => void) | null = null

  beforeEach(() => {
    layoutApplyTestTransport.reset()
    _resetLayoutFramePositionForTests()
    _resetPendingTabsForTests()
    store.setState(store.getInitialState(), true)
  })

  afterEach(async () => {
    stopWatch?.()
    stopWatch = null
    sync?.close()
    sync = null
    stopRoutes?.()
    stopRoutes = null
    layoutApplyTestTransport.reset()
    _resetLayoutFramePositionForTests()
    _resetPendingTabsForTests()
    await layoutApplyTestTransport.settle()
  })

  async function bootWorkspace(mode: 'paired' | 'local') {
    const worktreeId = mode === 'paired' ? WT : LOCAL_WT
    const repoPath = mode === 'paired' ? '/srv/repo' : '/local/repo'
    store.setState({
      activeWorktreeId: worktreeId,
      ...(mode === 'local' ? { groupsByWorktree: { [worktreeId]: [] } } : {}),
      repos: [
        { id: REPO_ID, path: repoPath, displayName: 'repo', badgeColor: '#000000', addedAt: 0 }
      ],
      worktreesByRepo: {
        [REPO_ID]: [
          makeWorktree({
            id: worktreeId,
            repoId: REPO_ID,
            path: repoPath,
            ...(mode === 'paired' ? { hostId: HOST_ID, runtimeOwnerEnvironmentId: ENV_ID } : {})
          })
        ]
      }
    })
    layoutApplyTestTransport.useMainModel(
      workspaceLayoutModelFromPublished(LOCAL_EXECUTION_HOST_ID, {
        [worktreeId]: initialLayout(worktreeId)
      })
    )
    if (mode === 'paired') {
      const translator = createServerLayoutFrameTranslator(ENV_ID)
      stopRoutes = provideServerLayoutApplyRoutes(ENV_ID, (id) =>
        id === WT
          ? {
              environmentId: ENV_ID,
              serverTabId: (tabId) => translator.serverTabId(WT, tabId),
              desktopTabId: (tabId) => translator.desktopTabId(WT, tabId),
              redraw: vi.fn(),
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
    } else {
      sync = openWorkspaceLayoutFrameSync(store)
    }
    sync.start()
    await Promise.resolve()
    await Promise.resolve()
    const emptyGroups: string[] = []
    stopWatch = store.subscribe((state) => {
      for (const group of state.groupsByWorktree[worktreeId] ?? []) {
        if (group.tabOrder.length === 0) {
          emptyGroups.push(group.id)
        }
      }
    })
    const sourceTabId = store.getState().unifiedTabsByWorktree[worktreeId]?.[0]?.id ?? TAB_1
    const intent = captureEditorOpenLinkIntent(store.getState(), worktreeId, sourceTabId)
    const openLink = (relativePath: string, onShown?: (result: EditorOpenResult | null) => void) =>
      store.getState().openFileForLink(
        {
          filePath: `${repoPath}/${relativePath}`,
          relativePath,
          worktreeId,
          language: 'typescript',
          mode: 'edit',
          runtimeEnvironmentId: mode === 'paired' ? ENV_ID : null
        },
        { forceContentReload: true },
        intent,
        onShown
      )
    return { worktreeId, repoPath, intent, emptyGroups, openLink }
  }

  it.each(['file', 'markdown-preview'] as const)(
    'never draws an empty group for a %s link on a paired host without layout.emptyGroups.v1 and keeps the new pane filled across frames',
    async (kind) => {
      const { repoPath, intent, emptyGroups, openLink } = await bootWorkspace('paired')
      layoutApplyTestTransport.answerWith('pending')
      const shown: (EditorOpenResult | null)[] = []

      if (kind === 'file') {
        openLink('src/app.ts', (result) => shown.push(result))
      } else {
        expect(
          store.getState().openMarkdownPreview(
            {
              filePath: `${repoPath}/docs/guide.md`,
              relativePath: 'docs/guide.md',
              worktreeId: WT,
              language: 'markdown',
              runtimeEnvironmentId: ENV_ID
            },
            { linkIntent: intent }
          )
        ).toBe(true)
      }

      // Before the host answers, no split group is created in the window.
      expect(emptyGroups).toEqual([])
      expect(store.getState().groupsByWorktree[WT]?.map((g) => g.id)).toEqual([GROUP_1])
      expect(store.getState().layoutByWorktree[WT]).toEqual({ type: 'leaf', groupId: GROUP_1 })

      const sent = layoutApplyTestTransport.sentOfType('openEditorTab')
      expect(sent).toHaveLength(1)
      const sentCommand = sent[0]!
      expect(sentCommand).toMatchObject({
        type: 'openEditorTab',
        workspace: WT,
        split: { besideGroupId: GROUP_1, direction: 'right' }
      })
      const newGroupId = sentCommand.groupId!
      expect(newGroupId).not.toBe(GROUP_1)

      layoutApplyTestTransport.answerWith('apply')
      layoutApplyTestTransport.answerPending()
      await layoutApplyTestTransport.settle()

      // Subsequent frame from the host must still show the new pane filled, never held empty.
      layoutApplyTestTransport.emitFrame(
        layoutSnapshotFrame(publishedLayoutsOf(layoutApplyTestTransport.mainModel!), 99)
      )
      await layoutApplyTestTransport.settle()

      const groups = store.getState().groupsByWorktree[WT] ?? []
      expect(groups.map((g) => g.id)).toEqual([GROUP_1, newGroupId])
      expect(groups.find((g) => g.id === newGroupId)?.tabOrder).toEqual([sentCommand.tabId])
      expect(store.getState().activeGroupIdByWorktree[WT]).toBe(newGroupId)
      if (kind === 'file') {
        expect(shown).toEqual([
          {
            fileId: store.getState().openFiles[0]?.id,
            viewStateId: sentCommand.tabId,
            groupId: newGroupId
          }
        ])
      }
      expect(emptyGroups).toEqual([])
    }
  )

  it('leaves layout unchanged and cleans up openFiles when the host refuses the split open', async () => {
    const { emptyGroups, openLink } = await bootWorkspace('paired')
    layoutApplyTestTransport.answerWith({ refuse: 'group_not_found' })
    const shown: (EditorOpenResult | null)[] = []

    const groupsBefore = store.getState().groupsByWorktree[WT]
    const layoutBefore = store.getState().layoutByWorktree[WT]
    const activeGroupBefore = store.getState().activeGroupIdByWorktree[WT]
    const tabsBefore = store.getState().unifiedTabsByWorktree[WT]

    openLink('src/app.ts', (result) => shown.push(result))
    await layoutApplyTestTransport.settle()

    expect(store.getState().groupsByWorktree[WT]).toEqual(groupsBefore)
    expect(store.getState().layoutByWorktree[WT]).toEqual(layoutBefore)
    expect(store.getState().activeGroupIdByWorktree[WT]).toBe(activeGroupBefore)
    expect(store.getState().unifiedTabsByWorktree[WT]).toEqual(tabsBefore)
    expect(store.getState().openFiles).toEqual([])
    expect(shown).toEqual([null])
    expect(emptyGroups).toEqual([])
  })

  it('reuses the pending split group when two links open before the layout owner answers', async () => {
    const { emptyGroups, openLink } = await bootWorkspace('paired')
    layoutApplyTestTransport.answerWith('pending')

    openLink('src/app.ts')
    openLink('src/app.ts')
    openLink('src/other.ts')

    const sent = layoutApplyTestTransport.sentOfType('openEditorTab')
    expect(sent).toHaveLength(3)
    const sharedGroupId = sent[0]!.groupId!
    expect(sent.map((cmd) => cmd.groupId)).toEqual([sharedGroupId, sharedGroupId, sharedGroupId])
    expect(sent.map((cmd) => cmd.split)).toEqual([
      { besideGroupId: GROUP_1, direction: 'right' },
      { besideGroupId: GROUP_1, direction: 'right' },
      { besideGroupId: GROUP_1, direction: 'right' }
    ])

    layoutApplyTestTransport.answerWith('apply')
    layoutApplyTestTransport.answerPending()
    await layoutApplyTestTransport.settle()

    const groups = store.getState().groupsByWorktree[WT] ?? []
    expect(groups.map((g) => g.id)).toEqual([GROUP_1, sharedGroupId])
    expect(groups.find((g) => g.id === sharedGroupId)?.tabOrder).toEqual([
      sent[0]!.tabId,
      sent[2]!.tabId
    ])
    expect(emptyGroups).toEqual([])
  })

  it('creates the split group and tab together when local main answers', async () => {
    const { emptyGroups, openLink } = await bootWorkspace('local')
    layoutApplyTestTransport.answerWith('pending')
    const shown: (EditorOpenResult | null)[] = []

    openLink('src/app.ts', (result) => shown.push(result))

    // Local main has not answered yet: no empty split group is drawn ahead of the tab.
    expect(emptyGroups).toEqual([])
    expect(store.getState().groupsByWorktree[LOCAL_WT]?.map((g) => g.id)).toEqual([GROUP_1])

    const sent = layoutApplyTestTransport.sentOfType('openEditorTab')
    expect(sent).toHaveLength(1)
    const newGroupId = sent[0]!.groupId!

    layoutApplyTestTransport.answerWith('apply')
    layoutApplyTestTransport.answerPending()
    await layoutApplyTestTransport.settle()

    const groups = store.getState().groupsByWorktree[LOCAL_WT] ?? []
    expect(groups.map((g) => g.id)).toEqual([GROUP_1, newGroupId])
    expect(groups.find((g) => g.id === newGroupId)?.tabOrder).toEqual([sent[0]!.tabId])
    expect(store.getState().activeGroupIdByWorktree[LOCAL_WT]).toBe(newGroupId)
    expect(shown).toEqual([
      {
        fileId: store.getState().openFiles[0]?.id,
        viewStateId: sent[0]!.tabId,
        groupId: newGroupId
      }
    ])
    expect(emptyGroups).toEqual([])
  })
})
