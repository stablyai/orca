import { makeUnifiedTab } from './tab-group.test-fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestStore } from '../../testing/app-store-test-fixture'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'

afterEach(() => {
  vi.useRealTimers()
})

describe('confirmPinnedTabClose', () => {
  it('reports a click the inter-request guard drops, so callers skip its side effects', () => {
    vi.useFakeTimers()
    const store = createTestStore()
    const first = vi.fn()
    const second = vi.fn()
    store.getState().requestPinnedTabCloseConfirm({ tabLabel: 'a', onConfirm: first })
    store
      .getState()
      .requestPinnedTabCloseConfirm({ tabLabel: 'b', unpinned: true, onConfirm: second })

    expect(store.getState().confirmPinnedTabClose()).toBe(true)
    expect(first).toHaveBeenCalledOnce()

    // The queued request just appeared; a click inside the guard is dropped.
    expect(store.getState().confirmPinnedTabClose()).toBe(false)
    expect(second).not.toHaveBeenCalled()

    vi.advanceTimersByTime(400)
    expect(store.getState().confirmPinnedTabClose()).toBe(true)
    expect(second).toHaveBeenCalledOnce()
    expect(store.getState().confirmPinnedTabClose()).toBe(false)
  })
})

function terminal(id: string): TerminalTab {
  return {
    id,
    ptyId: null,
    worktreeId: 'wt',
    title: id,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
}

describe('withdrawStalePinnedTabCloseRequests', () => {
  it('withdraws open and queued prompts whose terminal tab closed without the user', () => {
    const store = createTestStore()
    store.setState({
      tabsByWorktree: { wt: [terminal('t1'), terminal('t2'), terminal('t3')] }
    })
    const cancels = { t1: vi.fn(), t2: vi.fn(), t3: vi.fn() }
    const confirms = { t1: vi.fn(), t2: vi.fn(), t3: vi.fn() }
    for (const id of ['t1', 't2', 't3'] as const) {
      store.getState().requestPinnedTabCloseConfirm({
        tabLabel: id,
        onConfirm: confirms[id],
        onCancel: cancels[id],
        terminalTab: { worktreeId: 'wt', tabId: id }
      })
    }

    // The shells of t1 (open) and t2 (queued) exit; t3 stays.
    store.setState({ tabsByWorktree: { wt: [terminal('t3')] } })
    store.getState().withdrawStalePinnedTabCloseRequests()

    expect(cancels.t1).toHaveBeenCalledOnce()
    expect(cancels.t2).toHaveBeenCalledOnce()
    expect(cancels.t3).not.toHaveBeenCalled()
    expect(store.getState().pinnedTabCloseConfirm?.tabLabel).toBe('t3')
    expect(Object.values(confirms).some((confirm) => confirm.mock.calls.length > 0)).toBe(false)
  })

  it('keeps prompts that are not bound to a terminal tab', () => {
    const store = createTestStore()
    store.setState({ tabsByWorktree: {} })
    store.getState().requestPinnedTabCloseConfirm({ tabLabel: 'editor', onConfirm: vi.fn() })

    store.getState().withdrawStalePinnedTabCloseRequests()

    expect(store.getState().pinnedTabCloseConfirm?.tabLabel).toBe('editor')
  })
})

it('keeps a unified terminal open when a queued terminal exits', () => {
  const store = createTestStore()
  const onCancel = vi.fn()
  store.setState({
    tabsByWorktree: { wt: [terminal('queued')] },
    unifiedTabsByWorktree: {
      wt: [makeUnifiedTab({ id: 'host', entityId: 'live', worktreeId: 'wt', groupId: 'g' })]
    }
  })
  for (const tabId of ['live', 'queued']) {
    store.getState().requestPinnedTabCloseConfirm({
      tabLabel: tabId,
      onConfirm: vi.fn(),
      onCancel: () => onCancel(tabId),
      terminalTab: { worktreeId: 'wt', tabId }
    })
  }
  store.setState({ tabsByWorktree: {} })
  store.getState().withdrawStalePinnedTabCloseRequests()
  expect(onCancel.mock.calls).toEqual([['queued']])
  expect(store.getState().pinnedTabCloseConfirm?.tabLabel).toBe('live')
})
