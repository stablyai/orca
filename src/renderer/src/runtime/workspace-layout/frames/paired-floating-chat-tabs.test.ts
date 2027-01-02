import { beforeEach, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import { FLOATING_TERMINAL_WORKTREE_ID as FLOATING } from '#shared/workspace/identity/floating-workspace-id'
import { useAppStore } from '@/store/index'
import { reorderTabInGroup } from '../commands/tab-group-layout-owner-commands'
import { holdDrawnTabs } from '../intents/layout-owner-drawn-tab-holds'
import { setupFrames } from './local-pty-retirement.test-fixture'

const apply = vi.hoisted(() => vi.fn())
vi.mock('../commands/layout-apply-call', () => ({ callLayoutApply: apply }))
vi.mock('@/store/testing/app-store-test-fixture', () => ({ createTestStore: () => useAppStore }))
beforeEach(() => void apply.mockReset())

const mainLayout = (
  tabIds: string[],
  groups = [{ id: 'g', tabIds }]
): PublishedWorkspaceLayout => ({
  worktreeId: FLOATING,
  groups,
  ...(groups[0] ? { groupLayout: { type: 'leaf', groupId: 'g' } } : {}),
  tabs: tabIds.map((id) => ({
    id,
    kind: 'agent-session',
    entityId: 'chat',
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    createdAt: 1,
    customTitle: null,
    color: null,
    agentSessionAgent: 'claude'
  })),
  editorFiles: [],
  browserTabs: []
})

/** Main has `own`; the same chat id is also open from two paired computers. */
async function floatingPanel(own: string[]) {
  const { emit, store } = setupFrames(FLOATING)
  await emit({
    type: 'snapshot',
    epoch: 'e',
    seq: 1,
    workspaces: [{ key: FLOATING, layout: mainLayout(own) }]
  })
  for (const host of ['studio', 'laptop']) {
    store.getState().createUnifiedTab(FLOATING, 'agent-session', {
      id: host,
      entityId: 'chat',
      executionHostId: `runtime:${host}`,
      agentSessionAgent: 'claude',
      targetGroupId: 'g'
    })
  }
  let seq = 1
  const draw = (...layout: Parameters<typeof mainLayout>) =>
    emit({ type: 'workspace', key: FLOATING, seq: ++seq, layout: mainLayout(...layout) })
  const order = () =>
    (store.getState().groupsByWorktree[FLOATING] ?? []).flatMap((group) => group.tabOrder)
  expect(order()).toEqual([...own, 'studio', 'laptop'])
  return { draw, emit, order, store }
}

it("keeps paired computers' chats when main's tabs open, close, lose their group or redraw", async () => {
  const { draw, order, store } = await floatingPanel(['a'])
  await draw(['a', 'b'])
  expect(order()).toEqual(['a', 'studio', 'laptop', 'b'])
  holdDrawnTabs([{ workspace: FLOATING, ids: ['a'] }])()
  await draw([])
  expect(order()).toEqual(['studio', 'laptop'])
  await draw([], [])
  expect(order()).toEqual(['studio', 'laptop'])
  expect(store.getState().groupsByWorktree[FLOATING]?.[0]?.activeTabId).toBe('laptop')
})

it("keeps paired computers' chats when a fresh stream no longer lists the panel", async () => {
  const { emit, order } = await floatingPanel(['a'])
  await emit({ type: 'snapshot', epoch: 'e2', seq: 1, workspaces: [] })
  expect(order()).toEqual(['studio', 'laptop'])
})

it('closes one paired chat for good, leaving the same chat id from elsewhere', async () => {
  // Main's answer for a tab it does not hold: accepted, nothing changed.
  apply.mockImplementation((_target, _workspace, _command, answer) =>
    answer({ ok: true, result: { closed: [] } })
  )
  const { draw, order, store } = await floatingPanel(['a'])
  store.getState().closeUnifiedTab('studio')
  expect(order()).toEqual(['a', 'laptop'])
  await draw(['a', 'b'])
  expect(order()).toEqual(['a', 'laptop', 'b'])
})

const drag = (tabId: string, tabOrder: string[]) =>
  reorderTabInGroup(FLOATING, { kind: 'reorder', tabId, groupId: 'g', tabOrder })

it('draws a move past paired chats here and sends main only a change to its own order', async () => {
  const { draw, order } = await floatingPanel(['a', 'b'])
  drag('studio', ['studio', 'a', 'b', 'laptop'])
  drag('b', ['studio', 'a', 'laptop', 'b'])
  expect(apply).not.toHaveBeenCalled()
  drag('a', ['studio', 'laptop', 'b', 'a'])
  expect(apply.mock.lastCall?.[2]).toMatchObject({ type: 'moveTab', index: 1, afterTabId: 'b' })
  expect(order()).toEqual(['studio', 'a', 'laptop', 'b'])
  await draw(['b', 'a'])
  expect(order()).toEqual(['studio', 'b', 'a', 'laptop'])
})

it('moves nothing when main refuses a change to its own order', async () => {
  apply.mockImplementation((_target, _workspace, _command, answer) =>
    answer({ ok: false, code: 'tab_not_found' })
  )
  const { order } = await floatingPanel(['a', 'b'])
  drag('b', ['b', 'a', 'studio', 'laptop'])
  expect(apply).toHaveBeenCalledOnce()
  expect(order()).toEqual(['a', 'b', 'studio', 'laptop'])
})

it("tells main a reopened tab's place and pin, which the window drew first", async () => {
  const { order, store } = await floatingPanel(['a'])
  const tab = store.getState().createTab(FLOATING, 'g', undefined, { drawLocally: true })
  store.getState().pinTab(tab.id, { layoutOwnerHandled: true })
  expect(order()).toEqual([tab.id, 'a', 'studio', 'laptop'])
  store.getState().closeTab(tab.id)
  expect(order()).toEqual(['a', 'studio', 'laptop'])
  apply.mockClear()
  const closed = store.getState().recentlyClosedTabKindsByWorktree[FLOATING]![0]!
  expect(store.getState().reopenClosedTerminalTab(FLOATING, closed.order)).toBe(true)
  const reopened = order()[0]
  expect(order()).toEqual([reopened, 'a', 'studio', 'laptop'])
  expect(apply.mock.calls.map((call) => call[2])).toContainEqual({
    type: 'moveTab',
    tabId: reopened,
    toGroupId: 'g',
    index: 0,
    afterTabId: null,
    isPinned: true
  })
})
