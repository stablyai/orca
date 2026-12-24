// @vitest-environment happy-dom
import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { drawTabsFromMain, type TabsDrawnFromMain } from './tabs-drawn-from-main.test-fixture'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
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

const { useAppStore } = await import('@/store')
const { reopenClosedWorkspaceTab } =
  await import('@/components/terminal/tab-lifecycle/reopen-closed-workspace-tab')

const WT = 'wt-1'
const GROUP = 'group-1'
let main: TabsDrawnFromMain | undefined

const chatTab = (name: string, sortOrder: number): Tab => ({
  id: `tab-${name}`,
  entityId: name,
  groupId: GROUP,
  worktreeId: WT,
  executionHostId: 'local',
  contentType: 'agent-session',
  label: name,
  customLabel: null,
  color: null,
  sortOrder,
  createdAt: sortOrder
})

beforeEach(async () => {
  useAppStore.setState({
    activeWorktreeId: WT,
    activeWorkspaceExecutionHostId: 'local',
    getKnownWorktreeById: (id: string) =>
      id === WT ? makeWorktree({ id, repoId: 'repo-1', path: '/repo' }) : undefined,
    unifiedTabsByWorktree: { [WT]: ['A', 'B', 'C', 'D'].map(chatTab) },
    groupsByWorktree: {
      [WT]: [
        {
          id: GROUP,
          worktreeId: WT,
          activeTabId: 'tab-D',
          tabOrder: ['tab-A', 'tab-B', 'tab-C', 'tab-D']
        }
      ]
    },
    layoutByWorktree: { [WT]: { type: 'leaf', groupId: GROUP } },
    activeGroupIdByWorktree: { [WT]: GROUP }
  })
  main = await drawTabsFromMain(useAppStore)
})

afterEach(() => {
  main?.close()
  main = undefined
  useAppStore.setState(useAppStore.getInitialState(), true)
})

const openTabs = (): string[] =>
  (useAppStore.getState().unifiedTabsByWorktree[WT] ?? []).map((tab) => tab.label)

it('takes chats closed at once newest first, each at the index it reopens to', async () => {
  const { closeUnifiedTab } = useAppStore.getState()
  // All asked for before main drops the first, as Close Others does.
  closeUnifiedTab('tab-A', { recordClose: 'user' })
  closeUnifiedTab('tab-B')
  closeUnifiedTab('tab-C', { recordClose: 'user' })
  await main!.settle()
  expect(openTabs()).toEqual(['D'])

  const taken = [1, 2, 3].map(() => useAppStore.getState().reopenClosedTab(WT))
  expect(taken).toEqual([
    expect.objectContaining({ sessionId: 'C', position: { groupId: GROUP, groupIndex: 0 } }),
    expect.objectContaining({ sessionId: 'A', position: { groupId: GROUP, groupIndex: 0 } }),
    false
  ])
})

it('reopens the tab being closed when pressed before main answers the close', async () => {
  useAppStore.getState().openFile({
    filePath: '/repo/notes.md',
    relativePath: 'notes.md',
    worktreeId: WT,
    language: 'markdown',
    mode: 'edit'
  })
  await main!.settle()
  const file = useAppStore
    .getState()
    .unifiedTabsByWorktree[WT]?.find((tab) => tab.contentType === 'editor')

  useAppStore.getState().closeUnifiedTab(file!.id)
  reopenClosedWorkspaceTab(WT)
  await main!.settle()

  expect(openTabs()).toEqual(['A', 'B', 'C', 'D', 'notes.md'])
})
