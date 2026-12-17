import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { workspaceLayoutModelFromPublished } from '../../../../../../shared/workspace-layout/published-layout/workspace-layout-from-published'
import { isBrowserPageMountAdmitted } from '@/components/browser-pane/host-guest/retention/browser-page-mount-admission'
import { _resetLayoutFramePositionForTests } from '@/runtime/workspace-layout/frames/layout-frame-position'
import { isDrawnGroupLayoutHeld } from '@/runtime/workspace-layout/intents/layout-owner-drawn-tab-holds'
import { _resetPendingTabsForTests } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { provideServerLayoutApplyRoutes } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import { createServerLayoutFrameTranslator } from '@/runtime/workspace-layout/server/server-layout-frame-ids'
import {
  ENV,
  HOST_GROUP,
  LEAF_ID,
  WT,
  serverLayout,
  serverTerminalTab
} from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import {
  layoutApplyTestTransport,
  type LayoutApplyTestAnswer
} from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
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
  return { ...wrapped, callRuntimeRpc }
})

vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) => {
  const { runtimeLayoutClientWithTestFrames } =
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  const wrapped = runtimeLayoutClientWithTestFrames(await importOriginal())
  const subscribeRuntimeLayout: typeof wrapped.subscribeRuntimeLayout = (
    _t,
    params,
    onF,
    onS,
    onP
  ) => wrapped.subscribeRuntimeLayout({ kind: 'local' }, params, onF, onS, onP)
  return { ...wrapped, subscribeRuntimeLayout }
})

vi.mock('@/store/index', async () => {
  const { createTestStore } = await import('@/store/testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})

const { useAppStore: store } = await import('@/store/index')
const { openWorkspaceLayoutFrameSync } =
  await import('@/runtime/workspace-layout/frames/workspace-layout-frame-sync')

const TAB_1 = 'tab-1'
const REPO = { id: 'repo', path: '/worktree', displayName: 'repo', badgeColor: '#000', addedAt: 0 }

const snapshot = () => {
  const s = store.getState()
  return [
    s.groupsByWorktree[WT],
    s.layoutByWorktree[WT],
    s.unifiedTabsByWorktree[WT],
    s.activeGroupIdByWorktree[WT],
    s.activeTabType,
    s.activeBrowserTabId,
    s.activeBrowserTabIdByWorktree[WT]
  ]
}

const answerAndSettle = async (answer: LayoutApplyTestAnswer) => {
  layoutApplyTestTransport.answerWith(answer)
  layoutApplyTestTransport.answerPending()
  await layoutApplyTestTransport.settle()
}

function vanishSourceGroup() {
  const groupH = store.getState().createEmptySplitGroup(WT, HOST_GROUP, 'right')!
  expect(store.getState().dropUnifiedTab(TAB_1, { groupId: groupH })).toBe(true)
}

describe('file link split open layout invariants', () => {
  let sync: ReturnType<typeof openWorkspaceLayoutFrameSync> | null = null
  let stopRoutes: (() => void) | null = null
  let stopWatch: (() => void) | null = null

  const resetAll = () => {
    layoutApplyTestTransport.reset()
    _resetLayoutFramePositionForTests()
    _resetPendingTabsForTests()
  }

  beforeEach(() => {
    resetAll()
    store.setState(store.getInitialState(), true)
  })

  afterEach(async () => {
    stopWatch?.()
    await layoutApplyTestTransport.settle()
    await vi.waitFor(() => expect(isDrawnGroupLayoutHeld(WT)).toBe(false))
    sync?.close()
    stopRoutes?.()
    sync = stopRoutes = stopWatch = null
    resetAll()
  })

  async function boot(mode: 'paired' | 'twin') {
    const isPaired = mode === 'paired'
    const wt = { id: WT, repoId: REPO.id, path: REPO.path }
    store.setState({
      activeWorktreeId: WT,
      ...(isPaired ? {} : { groupsByWorktree: { [WT]: [] } }),
      repos: isPaired
        ? [REPO]
        : [
            { ...REPO, executionHostId: 'local' },
            { ...REPO, connectionId: 'box', executionHostId: 'ssh:box' }
          ],
      worktreesByRepo: {
        [REPO.id]: isPaired
          ? [
              makeWorktree({
                ...wt,
                hostId: toRuntimeExecutionHostId(ENV),
                runtimeOwnerEnvironmentId: ENV
              })
            ]
          : [makeWorktree({ ...wt, hostId: 'local' }), makeWorktree({ ...wt, hostId: 'ssh:box' })]
      }
    })
    layoutApplyTestTransport.useMainModel(
      workspaceLayoutModelFromPublished(LOCAL_EXECUTION_HOST_ID, {
        [WT]: serverLayout([serverTerminalTab(TAB_1, LEAF_ID, 'pty-1')])
      })
    )
    const translator = createServerLayoutFrameTranslator(ENV)
    if (isPaired) {
      stopRoutes = provideServerLayoutApplyRoutes(ENV, (id) =>
        id === WT
          ? {
              environmentId: ENV,
              serverTabId: (t) => translator.serverTabId(WT, t),
              desktopTabId: (t) => translator.desktopTabId(WT, t),
              redraw: vi.fn(),
              holdsEmptyGroups: false
            }
          : null
      )
    }
    sync = isPaired
      ? openWorkspaceLayoutFrameSync(store, {
          target: { kind: 'environment', environmentId: ENV },
          positionKey: ENV,
          draws: () => (key) => key === WT,
          translate: (frame) => translator.translate(frame)
        })
      : openWorkspaceLayoutFrameSync(store)
    sync.start()
    await Promise.resolve()
    await Promise.resolve()
    const emptyGroups: string[] = []
    stopWatch = store.subscribe((state) => {
      emptyGroups.push(
        ...(state.groupsByWorktree[WT] ?? []).filter((g) => !g.tabOrder.length).map((g) => g.id)
      )
    })
    const sourceTabId = store.getState().unifiedTabsByWorktree[WT]![0]!.id
    const intent = captureEditorOpenLinkIntent(store.getState(), WT, sourceTabId)
    const openLink = (
      kind: 'file' | 'markdown-preview',
      relativePath = kind === 'file' ? 'src/app.ts' : 'docs/guide.md',
      onShown?: (result: EditorOpenResult | null) => void
    ) => {
      const file = {
        filePath: `${REPO.path}/${relativePath}`,
        relativePath,
        worktreeId: WT,
        runtimeEnvironmentId: isPaired ? ENV : null
      }
      const s = store.getState()
      if (kind === 'file') {
        const opts = { forceContentReload: true }
        s.openFileForLink({ ...file, language: 'typescript', mode: 'edit' }, opts, intent, onShown)
      } else {
        expect(
          s.openMarkdownPreview({ ...file, language: 'markdown' }, { linkIntent: intent })
        ).toBe(true)
      }
    }
    return { emptyGroups, openLink }
  }

  it.each(['file', 'markdown-preview'] as const)(
    'never draws an empty group for a %s link on a paired host',
    async (kind) => {
      const { emptyGroups, openLink } = await boot('paired')
      layoutApplyTestTransport.answerWith('pending')
      openLink(kind)
      const [sent] = layoutApplyTestTransport.sentOfType('openEditorTab')
      expect(sent?.split).toEqual({ besideGroupId: HOST_GROUP, direction: 'right' })

      await answerAndSettle('apply')
      layoutApplyTestTransport.emitFrame(
        layoutSnapshotFrame(publishedLayoutsOf(layoutApplyTestTransport.mainModel!), 99)
      )
      await layoutApplyTestTransport.settle()

      const groups = store.getState().groupsByWorktree[WT] ?? []
      expect(groups.map((g) => g.id)).toEqual([HOST_GROUP, sent!.groupId])
      expect(groups[1]?.tabOrder).toEqual([sent!.tabId])
      expect(store.getState().activeGroupIdByWorktree[WT]).toBe(sent!.groupId)
      expect(emptyGroups).toEqual([])
    }
  )

  it.each([
    ['paired', 'markdown-preview', false],
    ['twin', 'file', true]
  ] as const)(
    'leaves layout unchanged when a %s %s split open is refused (source vanished: %s)',
    async (mode, kind, vanish) => {
      const { emptyGroups, openLink } = await boot(mode)
      layoutApplyTestTransport.answerWith(vanish ? 'pending' : { refuse: 'group_not_found' })
      const shown: (EditorOpenResult | null)[] = []
      let before = snapshot()
      openLink(kind, undefined, (r) => shown.push(r))
      if (vanish) {
        vanishSourceGroup()
        before = snapshot()
      }
      await answerAndSettle({ refuse: vanish ? 'host_not_owned' : 'group_not_found' })

      expect(snapshot()).toEqual(before)
      expect(store.getState().openFiles).toEqual([])
      expect(shown).toEqual(kind === 'file' ? [null] : [])
      // vanishSourceGroup draws an empty group on purpose.
      expect(vanish || emptyGroups.length === 0).toBe(true)
    }
  )

  it.each([
    ['paired', 'apply'],
    ['twin', { refuse: 'host_not_owned' as const }]
  ] as const)('reuses one pending split group across repeat clicks (%s)', async (mode, answer) => {
    const { emptyGroups, openLink } = await boot(mode)
    layoutApplyTestTransport.answerWith('pending')
    const shown: (EditorOpenResult | null)[] = []
    for (const path of ['src/app.ts', 'src/app.ts', 'src/other.ts']) {
      openLink('file', path, (r) => shown.push(r))
    }
    const sent = layoutApplyTestTransport.sentOfType('openEditorTab')
    const groupId = sent[0]!.groupId!
    expect(sent.map((c) => c.groupId)).toEqual([groupId, groupId, groupId])

    await answerAndSettle(answer)

    const [t0, , t2] = sent.map((c) => c.tabId)
    const groups = store.getState().groupsByWorktree[WT] ?? []
    expect(groups.map((g) => g.id)).toEqual([HOST_GROUP, groupId])
    expect(groups[1]?.tabOrder).toEqual([t0, t2])
    expect(shown.map((e) => e?.viewStateId)).toEqual([t0, t0, t2])
    expect(emptyGroups).toEqual([])
  })

  it('removes the browser record and mount when a delayed twin browser split loses its source', async () => {
    await boot('twin')
    store.setState({ activeTabType: 'simulator', activeTabTypeByWorktree: { [WT]: 'simulator' } })
    layoutApplyTestTransport.answerWith('pending')
    const created = store.getState().createBrowserTab(WT, 'https://example.test/', {
      browserRuntimeEnvironmentId: null,
      split: { sourceGroupId: HOST_GROUP, splitDirection: 'right' }
    })
    const pageId = created!.activePageId!
    vanishSourceGroup()
    const before = snapshot()
    await answerAndSettle({ refuse: 'host_not_owned' })

    expect(snapshot()).toEqual(before)
    expect(store.getState().browserTabsByWorktree[WT] ?? []).toEqual([])
    expect(store.getState().browserPagesByWorkspace).toEqual({})
    expect(store.getState().recentlyClosedBrowserTabsByWorktree[WT] ?? []).toEqual([])
    expect(isBrowserPageMountAdmitted(pageId)).toBe(false)
  })

  it('counts a new browser tab only once its delayed twin split is drawn', async () => {
    await boot('twin')
    const recordFeatureInteraction = vi.fn()
    store.setState({ recordFeatureInteraction })
    layoutApplyTestTransport.answerWith('pending')
    await store.getState().openNewBrowserTabInActiveWorkspace(HOST_GROUP, 'right')
    vanishSourceGroup()
    expect(recordFeatureInteraction).not.toHaveBeenCalledWith('browser-tab-created')
    await answerAndSettle({ refuse: 'host_not_owned' })

    expect(store.getState().browserTabsByWorktree[WT] ?? []).toEqual([])
    expect(recordFeatureInteraction).not.toHaveBeenCalledWith('browser-tab-created')
  })

  it('keeps selection when a foreground browser split is refused directly', async () => {
    await boot('paired')
    stopRoutes?.()
    const existing = store.getState().createBrowserTab(WT, 'https://existing.test/', {
      browserRuntimeEnvironmentId: null,
      targetGroupId: HOST_GROUP
    })
    store.setState({ activeTabType: 'terminal', activeTabTypeByWorktree: { [WT]: 'terminal' } })
    const before = snapshot()
    const refused = store.getState().createBrowserTab(WT, 'https://refused.test/', {
      browserRuntimeEnvironmentId: null,
      split: { sourceGroupId: 'missing-group', splitDirection: 'right' }
    })

    expect(refused).toBeUndefined()
    expect(snapshot()).toEqual(before)
    expect(store.getState().activeTabTypeByWorktree[WT]).toBe('terminal')
    expect(store.getState().browserTabsByWorktree[WT]?.map((t) => t.id)).toEqual([existing.id])
  })
})
