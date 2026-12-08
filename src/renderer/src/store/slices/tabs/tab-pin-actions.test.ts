import type * as RuntimeRpcCallModule from '../../../runtime/rpc/calls/runtime-rpc-call'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { makeWorktree } from '../worktrees/worktree.test-fixture'
import { drawTabsFromMain, type TabsDrawnFromMain } from './tabs-drawn-from-main.test-fixture'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import { refusalActsAsToday } from '@/runtime/workspace-layout/commands/layout-apply-send'
import { withLayoutOwnerTabProps } from '@/components/tab-bar/model/tab-bar-layout-owner-props'

vi.mock('../../../runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply({
    ...(await importOriginal<typeof RuntimeRpcCallModule>()),
    callRuntimeRpc: vi.fn().mockResolvedValue({ ok: true })
  })
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)
// The tab menu's sender reads the app store: make it this test's store.
vi.mock('@/store/index', async () => {
  const { createTestStore } = await import('../../testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})
vi.stubGlobal('window', { api: { worktrees: { updateMeta: vi.fn() }, ui: { set: vi.fn() } } })

const REPO = 'repo-1'
// One worktree id on this computer and on an SSH host: main answers its pins "as today".
const WT = `${REPO}::/work/feature`
const repoBase: Repo = {
  id: REPO,
  path: '/work/repo',
  displayName: 'repo',
  badgeColor: '#000',
  addedAt: 0
}

let main: TabsDrawnFromMain | undefined
afterEach(() => main?.close())

const { useAppStore: store } = await import('@/store/index')

async function twinWithEditorTab() {
  store.setState(store.getInitialState(), true)
  store.setState({
    activeWorktreeId: WT,
    repos: [
      { ...repoBase, executionHostId: 'local' },
      { ...repoBase, connectionId: 'box', executionHostId: 'ssh:box' }
    ],
    worktreesByRepo: {
      [REPO]: [
        makeWorktree({ id: WT, repoId: REPO, path: '/work/feature', hostId: 'local' }),
        makeWorktree({ id: WT, repoId: REPO, path: '/work/feature', hostId: 'ssh:box' })
      ]
    }
  })
  main = await drawTabsFromMain(store)
  store.getState().openFile({
    filePath: '/work/feature/a.ts',
    relativePath: 'a.ts',
    worktreeId: WT,
    language: 'typescript',
    mode: 'edit'
  })
  await main.settle()
  const [tab] = store.getState().unifiedTabsByWorktree[WT] ?? []
  expect(tab).toBeDefined()
  expect(refusalActsAsToday(store.getState(), WT, 'host_not_owned')).toBe(true)
  layoutApplyTestTransport.answerWith({ refuse: 'host_not_owned' })
  return { tabId: tab!.id, sentBefore: layoutApplyTestTransport.sent.length }
}

const pinned = (tabId: string) =>
  (store.getState().unifiedTabsByWorktree[WT] ?? []).find((tab) => tab.id === tabId)?.isPinned ===
  true

it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  'a pin main answers as today is asked once, then made here',
  async () => {
    const { tabId, sentBefore } = await twinWithEditorTab()
    store.getState().pinTab(tabId, { recordInteraction: false })
    await main!.settle()
    expect(layoutApplyTestTransport.sent.slice(sentBefore).map((c) => c.type)).toEqual([
      'setTabProps'
    ])
    expect(pinned(tabId)).toBe(true)
  }
)

it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  'a caller main already answered pins here at once, without asking again',
  async () => {
    const { tabId, sentBefore } = await twinWithEditorTab()
    store.getState().pinTab(tabId, { recordInteraction: false, layoutOwnerHandled: true })
    // Synchronous: a caller that places the tab next reads the pin.
    expect(pinned(tabId)).toBe(true)
    await main!.settle()
    expect(layoutApplyTestTransport.sent.length).toBe(sentBefore)
  }
)

it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  "the tab menu's as-today fallback pins with one request to main",
  async () => {
    const { tabId, sentBefore } = await twinWithEditorTab()
    const { togglePinned } = withLayoutOwnerTabProps(
      {
        togglePinned: (item, opts) => store.getState().pinTab(item.unifiedTabId, opts),
        makePreviewFilePermanent: () => {}
      },
      () => WT
    )
    togglePinned({ unifiedTabId: tabId, isPinned: false })
    await main!.settle()
    expect(layoutApplyTestTransport.sent.slice(sentBefore).map((c) => c.type)).toEqual([
      'setTabProps'
    ])
    expect(pinned(tabId)).toBe(true)
  }
)
