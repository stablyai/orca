// @vitest-environment happy-dom

import { describe, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { TEST_REPO } from '../../../repos/repo.test-fixture'
import { makeWorktree } from '../worktree.test-fixture'
import { planLegacyRendererCreatedWorktreeManualOrder } from './created-worktree-manual-order'

describe('createWorktree manual-sort placement', () => {
  it('delegates below-anchor planning to the host and folds companion updates atomically without calling updateWorktreesMeta', async () => {
    const mainWorktree = makeWorktree({
      id: `${TEST_REPO.id}::${TEST_REPO.path}`,
      repoId: TEST_REPO.id,
      path: TEST_REPO.path,
      isMainWorktree: true,
      displayName: 'main',
      manualOrder: 3000
    })
    const siblingWorktree = makeWorktree({
      id: `${TEST_REPO.id}::${TEST_REPO.path}/wt-a`,
      repoId: TEST_REPO.id,
      path: `${TEST_REPO.path}/wt-a`,
      isMainWorktree: false,
      displayName: 'wt-a',
      manualOrder: 2999.5
    })
    const createdWorktree = makeWorktree({
      id: `${TEST_REPO.id}::${TEST_REPO.path}/wt-new`,
      repoId: TEST_REPO.id,
      path: `${TEST_REPO.path}/wt-new`,
      isMainWorktree: false,
      displayName: 'wt-new',
      manualOrder: 9000
    })

    let resolveCreate!: (value: unknown) => void
    const create = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve
        })
    )
    Object.assign(window, { api: { worktrees: { create } } })

    const store = createTestStore()
    seedStore(store, {
      sortBy: 'manual',
      activeWorktreeId: mainWorktree.id,
      worktreesByRepo: {
        [TEST_REPO.id]: [mainWorktree, siblingWorktree]
      }
    })
    const updateWorktreesMeta = vi.fn().mockResolvedValue(undefined)
    store.setState({ updateWorktreesMeta })

    const pending = store.getState().createWorktree({ repoId: TEST_REPO.id, name: 'wt-new' })
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce())

    const sentArgs = create.mock.calls[0]![0]
    expect(sentArgs.manualOrder).toBeUndefined()
    expect(sentArgs.manualOrderPlacement).toEqual({ anchorWorktreeId: mainWorktree.id })

    resolveCreate({
      worktree: createdWorktree,
      companionManualOrderUpdates: [{ worktreeId: mainWorktree.id, manualOrder: 10_000 }]
    })
    await pending

    expect(updateWorktreesMeta).not.toHaveBeenCalled()
    const rows = store.getState().worktreesByRepo[TEST_REPO.id]!
    expect(rows.find((row) => row.id === mainWorktree.id)?.manualOrder).toBe(10_000)
    expect(rows.find((row) => row.id === createdWorktree.id)?.manualOrder).toBe(9000)
    expect(rows.find((row) => row.id === siblingWorktree.id)?.manualOrder).toBe(2999.5)
  })

  it('never replays stale companion ranks over an intervening user reorder during an in-flight create', async () => {
    const mainWorktree = makeWorktree({
      id: `${TEST_REPO.id}::${TEST_REPO.path}`,
      repoId: TEST_REPO.id,
      path: TEST_REPO.path,
      isMainWorktree: true,
      displayName: 'main',
      manualOrder: 3000
    })
    const siblingWorktree = makeWorktree({
      id: `${TEST_REPO.id}::${TEST_REPO.path}/wt-a`,
      repoId: TEST_REPO.id,
      path: `${TEST_REPO.path}/wt-a`,
      isMainWorktree: false,
      displayName: 'wt-a',
      manualOrder: 2999.5
    })
    const createdWorktree = makeWorktree({
      id: `${TEST_REPO.id}::${TEST_REPO.path}/wt-new`,
      repoId: TEST_REPO.id,
      path: `${TEST_REPO.path}/wt-new`,
      isMainWorktree: false,
      displayName: 'wt-new',
      manualOrder: 10_000
    })

    let resolveCreate!: (value: unknown) => void
    const create = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve
        })
    )
    Object.assign(window, { api: { worktrees: { create } } })

    const store = createTestStore()
    seedStore(store, {
      sortBy: 'manual',
      activeWorktreeId: null,
      worktreesByRepo: {
        [TEST_REPO.id]: [mainWorktree, siblingWorktree]
      }
    })
    const updateWorktreesMeta = vi.fn().mockResolvedValue(undefined)
    store.setState({ updateWorktreesMeta })

    const pending = store.getState().createWorktree({ repoId: TEST_REPO.id, name: 'wt-new' })
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce())

    // While the create request is in flight, the user moves main below wt-a.
    store.setState({
      worktreesByRepo: {
        [TEST_REPO.id]: [
          { ...siblingWorktree, manualOrder: 4000 },
          { ...mainWorktree, manualOrder: 1000 }
        ]
      }
    })

    // Host planned against the live reordered state and returned no companion updates.
    resolveCreate({ worktree: createdWorktree })
    await pending

    expect(updateWorktreesMeta).not.toHaveBeenCalled()
    const rows = store.getState().worktreesByRepo[TEST_REPO.id]!
    expect(rows.find((row) => row.id === mainWorktree.id)?.manualOrder).toBe(1000)
    expect(rows.find((row) => row.id === siblingWorktree.id)?.manualOrder).toBe(4000)
    expect(rows.find((row) => row.id === createdWorktree.id)?.manualOrder).toBe(10_000)
  })

  it('legacy remote fallback uses midpoint when gap is open and falls back to now without companion writes when collapsed', () => {
    const mainWorktree = makeWorktree({
      id: `${TEST_REPO.id}::${TEST_REPO.path}`,
      repoId: TEST_REPO.id,
      path: TEST_REPO.path,
      isMainWorktree: true,
      displayName: 'main',
      manualOrder: 3000
    })
    const openSibling = makeWorktree({
      id: `${TEST_REPO.id}::${TEST_REPO.path}/wt-a`,
      repoId: TEST_REPO.id,
      path: `${TEST_REPO.path}/wt-a`,
      isMainWorktree: false,
      displayName: 'wt-a',
      manualOrder: 2000
    })
    const collapsedSibling = { ...openSibling, manualOrder: 2999.5 }

    expect(
      planLegacyRendererCreatedWorktreeManualOrder(
        {
          worktreesByRepo: { [TEST_REPO.id]: [mainWorktree, openSibling] },
          worktreeLineageById: {}
        },
        {
          repoId: TEST_REPO.id,
          executionHostId: 'local',
          anchorWorktreeId: mainWorktree.id,
          isNested: false,
          now: 10_000
        }
      )
    ).toBe(2500)

    expect(
      planLegacyRendererCreatedWorktreeManualOrder(
        {
          worktreesByRepo: { [TEST_REPO.id]: [mainWorktree, collapsedSibling] },
          worktreeLineageById: {}
        },
        {
          repoId: TEST_REPO.id,
          executionHostId: 'local',
          anchorWorktreeId: mainWorktree.id,
          isNested: false,
          now: 10_000
        }
      )
    ).toBe(10_000)
  })

  it('preserves user reorders made while create waited on setup/startup and reconciles from host (index-0 bump and full reindex)', async () => {
    const runScenario = async (
      companionUpdates: {
        worktreeId: string
        manualOrder: number
        previousManualOrder: number
      }[]
    ) => {
      const mainWorktree = makeWorktree({
        id: `${TEST_REPO.id}::${TEST_REPO.path}`,
        repoId: TEST_REPO.id,
        path: TEST_REPO.path,
        isMainWorktree: true,
        displayName: 'main',
        manualOrder: 3000
      })
      const siblingWorktree = makeWorktree({
        id: `${TEST_REPO.id}::${TEST_REPO.path}/wt-a`,
        repoId: TEST_REPO.id,
        path: `${TEST_REPO.path}/wt-a`,
        isMainWorktree: false,
        displayName: 'wt-a',
        manualOrder: 2999.5
      })
      const createdWorktree = makeWorktree({
        id: `${TEST_REPO.id}::${TEST_REPO.path}/wt-new`,
        repoId: TEST_REPO.id,
        path: `${TEST_REPO.path}/wt-new`,
        isMainWorktree: false,
        displayName: 'wt-new',
        manualOrder: 9000
      })
      let resolveCreate!: (value: unknown) => void
      const create = vi.fn(
        () =>
          new Promise((resolve) => {
            resolveCreate = resolve
          })
      )
      Object.assign(window, { api: { worktrees: { create } } })

      const store = createTestStore()
      seedStore(store, {
        sortBy: 'manual',
        activeWorktreeId: mainWorktree.id,
        worktreesByRepo: { [TEST_REPO.id]: [mainWorktree, siblingWorktree] }
      })
      const fetchWorktrees = vi.fn().mockResolvedValue(true)
      store.setState({ fetchWorktrees })

      const pending = store.getState().createWorktree({ repoId: TEST_REPO.id, name: 'wt-new' })
      await vi.waitFor(() => expect(create).toHaveBeenCalledOnce())

      // User reordered main to 500 while setup/startup waited.
      store.setState({
        worktreesByRepo: {
          [TEST_REPO.id]: [{ ...mainWorktree, manualOrder: 500 }, siblingWorktree]
        }
      })

      resolveCreate({
        worktree: createdWorktree,
        companionManualOrderUpdates: companionUpdates
      })
      await pending

      const rows = store.getState().worktreesByRepo[TEST_REPO.id]!
      expect(rows.find((row) => row.id === mainWorktree.id)?.manualOrder).toBe(500)
      expect(rows.find((row) => row.id === siblingWorktree.id)?.manualOrder).toBe(2999.5)
      expect(fetchWorktrees).toHaveBeenCalledWith(TEST_REPO.id, { executionHostId: 'local' })
    }

    // Index-0 bump case
    await runScenario([
      {
        worktreeId: `${TEST_REPO.id}::${TEST_REPO.path}`,
        manualOrder: 10_000,
        previousManualOrder: 3000
      }
    ])
    // Full-reindex case
    await runScenario([
      {
        worktreeId: `${TEST_REPO.id}::${TEST_REPO.path}`,
        manualOrder: 10_000,
        previousManualOrder: 3000
      },
      {
        worktreeId: `${TEST_REPO.id}::${TEST_REPO.path}/wt-a`,
        manualOrder: 8000,
        previousManualOrder: 2999.5
      }
    ])
  })
})
