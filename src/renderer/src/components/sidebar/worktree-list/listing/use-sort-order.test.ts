// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { patchWorktreeSortOrders } from '@/store/slices/worktrees/listing/worktree-sort-order-patch'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { WorkspaceSortBy as SortBy } from '../../../../../../shared/workspace-view/workspace-row-sort'
import { getWorktreeIdFromHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { useSidebarWorktreeSortOrder } from './use-sort-order'

type HookProps = {
  repoMap: Map<string, Repo>
  sortBy: SortBy
}

describe('useSidebarWorktreeSortOrder', () => {
  const originalApi = window.api

  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  afterEach(() => {
    cleanup()
    Object.assign(window, { api: originalApi })
    vi.restoreAllMocks()
  })

  it('persists again when returning to live Smart after an external save occurred during Manual mode', () => {
    const persistSortOrder = vi.fn().mockResolvedValue(undefined)
    Object.assign(window, { api: { worktrees: { persistSortOrder } } })

    const wtA = makeWorktree({
      id: `${TEST_REPO.id}::/a`,
      repoId: TEST_REPO.id,
      path: '/a',
      displayName: 'alpha',
      lastActivityAt: 2000,
      sortOrder: 2
    })
    const wtB = makeWorktree({
      id: `${TEST_REPO.id}::/b`,
      repoId: TEST_REPO.id,
      path: '/b',
      displayName: 'beta',
      lastActivityAt: 1000,
      sortOrder: 1
    })
    useAppStore.setState({
      repos: [TEST_REPO],
      worktreesByRepo: { [TEST_REPO.id]: [wtA, wtB] },
      tabsByWorktree: {
        [wtA.id]: [makeTab({ id: 'tab-a', worktreeId: wtA.id })]
      },
      ptyIdsByTabId: { 'tab-a': ['pty-a'] }
    })

    const repoMap = new Map<string, Repo>([[TEST_REPO.id, TEST_REPO]])
    const { result, rerender } = renderHook(
      (props: HookProps) => useSidebarWorktreeSortOrder(props),
      { initialProps: { repoMap, sortBy: 'smart' } }
    )

    expect(result.current.map(getWorktreeIdFromHostIdentity)).toEqual([wtA.id, wtB.id])
    expect(persistSortOrder).toHaveBeenCalledTimes(1)
    expect(persistSortOrder).toHaveBeenLastCalledWith({
      orderedIds: [wtA.id, wtB.id],
      hostIds: ['local', 'local']
    })

    // Staying in live Smart with unchanged order does not emit a duplicate save.
    act(() => {
      useAppStore.setState((s) => ({ settledSortEpoch: s.settledSortEpoch + 1 }))
    })
    expect(persistSortOrder).toHaveBeenCalledTimes(1)

    // Switch to Manual mode and receive an external sortOrder save flipping the persisted order.
    rerender({ repoMap, sortBy: 'manual' })
    expect(persistSortOrder).toHaveBeenCalledTimes(1)

    act(() => {
      useAppStore.setState((s) =>
        patchWorktreeSortOrders(s, TEST_REPO.id, 'local', [
          { worktreeId: wtB.id, sortOrder: 10 },
          { worktreeId: wtA.id, sortOrder: 5 }
        ])
      )
    })
    expect(result.current.map(getWorktreeIdFromHostIdentity)).toEqual([wtB.id, wtA.id])
    expect(persistSortOrder).toHaveBeenCalledTimes(1)

    // Returning to live Smart computes the pre-Manual order [wtA, wtB] and must still persist it.
    rerender({ repoMap, sortBy: 'smart' })
    expect(result.current.map(getWorktreeIdFromHostIdentity)).toEqual([wtA.id, wtB.id])
    expect(persistSortOrder).toHaveBeenCalledTimes(2)
    expect(persistSortOrder).toHaveBeenLastCalledWith({
      orderedIds: [wtA.id, wtB.id],
      hostIds: ['local', 'local']
    })
  })
})
