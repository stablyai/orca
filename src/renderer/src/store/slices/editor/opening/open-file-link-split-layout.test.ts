import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { workspaceLayoutModelFromPublished } from '../../../../../../shared/workspace-layout/published-layout/workspace-layout-from-published'
import type { PublishedWorkspaceLayout } from '../../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { isBrowserPageMountAdmitted } from '@/components/browser-pane/host-guest/retention/browser-page-mount-admission'
import { refusalActsAsToday } from '@/runtime/workspace-layout/commands/layout-apply-send'
import { _resetLayoutFramePositionForTests } from '@/runtime/workspace-layout/frames/layout-frame-position'
import {
  isDrawnGroupLayoutHeld,
  onDrawnTabsRedraw
} from '@/runtime/workspace-layout/intents/layout-owner-drawn-tab-holds'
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
  const callRuntimeRpc: typeof wrapped.callRuntimeRpc = (target, method, params, options) =>
    wrapped.callRuntimeRpc(
      method === 'layout.apply' ? { kind: 'local' } : target,
      method,
      params,
      options
    )
  return {
    ...wrapped,
    callRuntimeRpc
  }
})

vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) => {
  const { runtimeLayoutClientWithTestFrames } =
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  const wrapped = runtimeLayoutClientWithTestFrames(await importOriginal())
  const subscribeRuntimeLayout: typeof wrapped.subscribeRuntimeLayout = (
    _target,
    params,
    onFrame,
    onStatus,
    onPosition
  ) => wrapped.subscribeRuntimeLayout({ kind: 'local' }, params, onFrame, onStatus, onPosition)
  return {
    ...wrapped,
    subscribeRuntimeLayout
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

function waitForDrawnGroupLayoutRelease(worktreeId: string): Promise<void> {
  if (!isDrawnGroupLayoutHeld(worktreeId)) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    const stop = onDrawnTabsRedraw(() => {
      if (!isDrawnGroupLayoutHeld(worktreeId)) {
        stop()
        resolve()
      }
    })
  })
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
    await layoutApplyTestTransport.settle()
    await waitForDrawnGroupLayoutRelease(LOCAL_WT)
    sync?.close()
    sync = null
    stopRoutes?.()
    stopRoutes = null
    layoutApplyTestTransport.reset()
    _resetLayoutFramePositionForTests()
    _resetPendingTabsForTests()
  })

  async function bootWorkspace(mode: 'paired' | 'local' | 'twin') {
    const worktreeId = mode === 'paired' ? WT : LOCAL_WT
    const repoPath = mode === 'paired' ? '/srv/repo' : '/local/repo'
    const baseRepo = {
      id: REPO_ID,
      path: repoPath,
      displayName: 'repo',
      badgeColor: '#000000',
      addedAt: 0
    }
    store.setState({
      activeWorktreeId: worktreeId,
      ...(mode !== 'paired' ? { groupsByWorktree: { [worktreeId]: [] } } : {}),
      repos:
        mode === 'twin'
          ? [
              { ...baseRepo, executionHostId: 'local' },
              { ...baseRepo, connectionId: 'box', executionHostId: 'ssh:box' }
            ]
          : [baseRepo],
      worktreesByRepo: {
        [REPO_ID]:
          mode === 'twin'
            ? [
                makeWorktree({ id: worktreeId, repoId: REPO_ID, path: repoPath, hostId: 'local' }),
                makeWorktree({ id: worktreeId, repoId: REPO_ID, path: repoPath, hostId: 'ssh:box' })
              ]
            : [
                makeWorktree({
                  id: worktreeId,
                  repoId: REPO_ID,
                  path: repoPath,
                  ...(mode === 'paired'
                    ? { hostId: HOST_ID, runtimeOwnerEnvironmentId: ENV_ID }
                    : {})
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
    const openMarkdownLink = (relativePath: string) =>
      store.getState().openMarkdownPreview(
        {
          filePath: `${repoPath}/${relativePath}`,
          relativePath,
          worktreeId,
          language: 'markdown',
          runtimeEnvironmentId: mode === 'paired' ? ENV_ID : null
        },
        { linkIntent: intent }
      )
    return { worktreeId, repoPath, intent, emptyGroups, openLink, openMarkdownLink }
  }

  it.each(['file', 'markdown-preview'] as const)(
    'never draws an empty group for a %s link on a paired host without layout.emptyGroups.v1 and keeps the new pane filled across frames',
    async (kind) => {
      const { emptyGroups, openLink, openMarkdownLink } = await bootWorkspace('paired')
      layoutApplyTestTransport.answerWith('pending')
      const shown: (EditorOpenResult | null)[] = []

      if (kind === 'file') {
        openLink('src/app.ts', (result) => shown.push(result))
      } else {
        expect(openMarkdownLink('docs/guide.md')).toBe(true)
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

  it.each(['file', 'markdown-preview'] as const)(
    'leaves layout unchanged and cleans up openFiles when the host refuses a %s split open',
    async (kind) => {
      const { emptyGroups, openLink, openMarkdownLink } = await bootWorkspace('paired')
      layoutApplyTestTransport.answerWith({ refuse: 'group_not_found' })
      const shown: (EditorOpenResult | null)[] = []

      const groupsBefore = store.getState().groupsByWorktree[WT]
      const layoutBefore = store.getState().layoutByWorktree[WT]
      const activeGroupBefore = store.getState().activeGroupIdByWorktree[WT]
      const tabsBefore = store.getState().unifiedTabsByWorktree[WT]

      if (kind === 'file') {
        openLink('src/app.ts', (result) => shown.push(result))
      } else {
        expect(openMarkdownLink('docs/guide.md')).toBe(true)
      }
      await layoutApplyTestTransport.settle()

      expect(store.getState().groupsByWorktree[WT]).toEqual(groupsBefore)
      expect(store.getState().layoutByWorktree[WT]).toEqual(layoutBefore)
      expect(store.getState().activeGroupIdByWorktree[WT]).toBe(activeGroupBefore)
      expect(store.getState().unifiedTabsByWorktree[WT]).toEqual(tabsBefore)
      expect(store.getState().openFiles).toEqual([])
      if (kind === 'file') {
        expect(shown).toEqual([null])
      }
      expect(emptyGroups).toEqual([])
    }
  )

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

  it('reuses the pending split group on the twin asToday path when links open inside the round trip', async () => {
    const { emptyGroups, openLink } = await bootWorkspace('twin')
    expect(refusalActsAsToday(store.getState(), LOCAL_WT, 'host_not_owned')).toBe(true)
    layoutApplyTestTransport.answerWith('pending')
    const shown: (EditorOpenResult | null)[] = []

    const firstProposed = openLink('src/app.ts', (result) => shown.push(result))
    openLink('src/app.ts', (result) => shown.push(result))
    openLink('src/other.ts', (result) => shown.push(result))

    const sent = layoutApplyTestTransport.sentOfType('openEditorTab')
    expect(sent).toHaveLength(3)
    const sharedGroupId = sent[0]!.groupId!
    expect(firstProposed).toMatchObject({ groupId: sharedGroupId })
    expect(sent.map((cmd) => cmd.groupId)).toEqual([sharedGroupId, sharedGroupId, sharedGroupId])
    expect(store.getState().groupsByWorktree[LOCAL_WT]?.map((g) => g.id)).toEqual([GROUP_1])

    layoutApplyTestTransport.answerWith({ refuse: 'host_not_owned' })
    layoutApplyTestTransport.answerPending()
    await layoutApplyTestTransport.settle()

    const groups = store.getState().groupsByWorktree[LOCAL_WT] ?? []
    expect(groups.map((g) => g.id)).toEqual([GROUP_1, sharedGroupId])
    expect(groups.find((g) => g.id === sharedGroupId)?.tabOrder).toEqual([
      sent[0]!.tabId,
      sent[2]!.tabId
    ])
    expect(store.getState().activeGroupIdByWorktree[LOCAL_WT]).toBe(sharedGroupId)
    expect(shown.map((entry) => entry?.groupId)).toEqual([
      sharedGroupId,
      sharedGroupId,
      sharedGroupId
    ])
    expect(shown.map((entry) => entry?.viewStateId)).toEqual([
      sent[0]!.tabId,
      sent[0]!.tabId,
      sent[2]!.tabId
    ])
    expect(emptyGroups).toEqual([])
  })

  it.each(['file', 'markdown-preview'] as const)(
    'refuses a delayed twin asToday %s split open when its source group vanishes before the reply',
    async (kind) => {
      const { openLink, openMarkdownLink } = await bootWorkspace('twin')
      expect(refusalActsAsToday(store.getState(), LOCAL_WT, 'host_not_owned')).toBe(true)
      layoutApplyTestTransport.answerWith('pending')
      const shown: (EditorOpenResult | null)[] = []

      if (kind === 'file') {
        openLink('src/app.ts', (result) => shown.push(result))
      } else {
        expect(openMarkdownLink('docs/guide.md')).toBe(true)
      }
      const sent = layoutApplyTestTransport.sentOfType('openEditorTab')
      expect(sent).toHaveLength(1)
      expect(sent[0]!.split).toEqual({ besideGroupId: GROUP_1, direction: 'right' })

      const groupH = store.getState().createEmptySplitGroup(LOCAL_WT, GROUP_1, 'right')!
      expect(store.getState().dropUnifiedTab(TAB_1, { groupId: groupH })).toBe(true)
      expect(store.getState().groupsByWorktree[LOCAL_WT]?.map((g) => g.id)).toEqual([groupH])
      expect(store.getState().layoutByWorktree[LOCAL_WT]).toEqual({ type: 'leaf', groupId: groupH })

      const groupsBefore = store.getState().groupsByWorktree[LOCAL_WT]
      const layoutBefore = store.getState().layoutByWorktree[LOCAL_WT]
      const activeGroupBefore = store.getState().activeGroupIdByWorktree[LOCAL_WT]
      const tabsBefore = store.getState().unifiedTabsByWorktree[LOCAL_WT]

      layoutApplyTestTransport.answerWith({ refuse: 'host_not_owned' })
      layoutApplyTestTransport.answerPending()
      await layoutApplyTestTransport.settle()

      expect(store.getState().unifiedTabsByWorktree[LOCAL_WT]).toEqual(tabsBefore)
      expect(store.getState().groupsByWorktree[LOCAL_WT]).toEqual(groupsBefore)
      expect(store.getState().layoutByWorktree[LOCAL_WT]).toEqual(layoutBefore)
      expect(store.getState().activeGroupIdByWorktree[LOCAL_WT]).toBe(activeGroupBefore)
      expect(store.getState().openFiles).toEqual([])
      if (kind === 'file') {
        expect(shown).toEqual([null])
      }
    }
  )

  it('cleans up the browser record, page and mount admission when a delayed twin asToday browser split open loses its source group', async () => {
    await bootWorkspace('twin')
    expect(refusalActsAsToday(store.getState(), LOCAL_WT, 'host_not_owned')).toBe(true)
    layoutApplyTestTransport.answerWith('pending')

    const created = store.getState().createBrowserTab(LOCAL_WT, 'https://example.test/', {
      browserRuntimeEnvironmentId: null,
      split: { sourceGroupId: GROUP_1, splitDirection: 'right' }
    })
    expect(created).toBeDefined()
    const pageId = created!.activePageId!
    expect(isBrowserPageMountAdmitted(pageId)).toBe(true)

    const sent = layoutApplyTestTransport.sentOfType('openBrowserTab')
    expect(sent).toHaveLength(1)
    expect(sent[0]!.split).toEqual({ besideGroupId: GROUP_1, direction: 'right' })

    const groupH = store.getState().createEmptySplitGroup(LOCAL_WT, GROUP_1, 'right')!
    expect(store.getState().dropUnifiedTab(TAB_1, { groupId: groupH })).toBe(true)
    expect(store.getState().groupsByWorktree[LOCAL_WT]?.map((g) => g.id)).toEqual([groupH])
    expect(store.getState().layoutByWorktree[LOCAL_WT]).toEqual({ type: 'leaf', groupId: groupH })

    const groupsBefore = store.getState().groupsByWorktree[LOCAL_WT]
    const layoutBefore = store.getState().layoutByWorktree[LOCAL_WT]
    const activeGroupBefore = store.getState().activeGroupIdByWorktree[LOCAL_WT]
    const tabsBefore = store.getState().unifiedTabsByWorktree[LOCAL_WT]

    layoutApplyTestTransport.answerWith({ refuse: 'host_not_owned' })
    layoutApplyTestTransport.answerPending()
    await layoutApplyTestTransport.settle()

    expect(store.getState().unifiedTabsByWorktree[LOCAL_WT]).toEqual(tabsBefore)
    expect(store.getState().groupsByWorktree[LOCAL_WT]).toEqual(groupsBefore)
    expect(store.getState().layoutByWorktree[LOCAL_WT]).toEqual(layoutBefore)
    expect(store.getState().activeGroupIdByWorktree[LOCAL_WT]).toBe(activeGroupBefore)
    expect(store.getState().browserTabsByWorktree[LOCAL_WT] ?? []).toEqual([])
    expect(store.getState().browserPagesByWorkspace[created!.id]).toBeUndefined()
    expect(store.getState().recentlyClosedBrowserTabsByWorktree[LOCAL_WT] ?? []).toEqual([])
    expect(isBrowserPageMountAdmitted(pageId)).toBe(false)
  })
})
