// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { createTestStore } from '../../testing/app-store-test-fixture'
import { makeWorktree } from '../worktrees/worktree.test-fixture'

vi.stubGlobal('window', {
  ...globalThis.window,
  api: { worktrees: { updateMeta: vi.fn() }, ui: { set: vi.fn() }, pty: { kill: vi.fn() } }
})

const WT = 'wt-1'

it('reopens a closed pinned tab pinned and in its place', () => {
  const store = createTestStore()
  store.setState({
    activeWorktreeId: WT,
    activeWorkspaceExecutionHostId: 'local',
    getKnownWorktreeById: (id: string) =>
      id === WT ? makeWorktree({ id, repoId: 'repo-1', path: '/repo' }) : undefined
  })
  const state = () => store.getState()
  const [first, second, third] = [
    state().createTab(WT),
    state().createTab(WT),
    state().createTab(WT)
  ]
  const unifiedIdOf = (entityId: string) =>
    state().unifiedTabsByWorktree[WT]!.find((tab) => tab.entityId === entityId)!.id
  state().pinTab(unifiedIdOf(first.id))
  state().pinTab(unifiedIdOf(second.id))

  state().closeTab(first.id)
  expect(state().reopenClosedTerminalTab(WT)).toBe(true)

  const tabs = state().unifiedTabsByWorktree[WT]!
  const order = state().groupsByWorktree[WT]![0]!.tabOrder.map((id) =>
    tabs.find((tab) => tab.id === id)!
  )
  expect(order.map((tab) => tab.isPinned === true)).toEqual([true, true, false])
  expect(order.slice(1).map((tab) => tab.entityId)).toEqual([second.id, third.id])
})
