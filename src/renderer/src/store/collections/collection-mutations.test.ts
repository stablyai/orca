import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore } from '../testing/app-store-test-fixture'
import { makeWorktree } from '../slices/worktrees/worktree.test-fixture'
import { createCollection } from '../../../../shared/collections'

const { callRuntimeRpc } = vi.hoisted(() => ({ callRuntimeRpc: vi.fn() }))
vi.mock('../../runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc }))

const collectionsCreate = vi.fn()
const collectionsDelete = vi.fn()
const uiSet = vi.fn()

describe('collection mutations', () => {
  beforeEach(() => {
    callRuntimeRpc.mockReset()
    collectionsCreate.mockReset()
    collectionsDelete.mockReset().mockResolvedValue(true)
    uiSet.mockReset().mockResolvedValue(undefined)
    vi.stubGlobal('window', {
      api: {
        collections: { create: collectionsCreate, delete: collectionsDelete },
        ui: { set: uiSet }
      }
    })
  })

  it('removes collection collapse keys and memberships when deleting a collection', async () => {
    const store = createTestStore()
    const worktree = makeWorktree({
      id: 'wt-1',
      repoId: 'repo-1',
      collectionIds: ['collection-1', 'collection-2']
    })
    store.setState({
      collectionsHostId: 'local',
      collections: [
        { ...createCollection({ name: 'One', order: 0 }), id: 'collection-1' },
        { ...createCollection({ name: 'Two', order: 1 }), id: 'collection-2' }
      ],
      worktreesByRepo: { 'repo-1': [worktree] },
      collapsedGroups: new Set([
        'collection:collection-1',
        'collection:collection-1:repo:repo-1',
        'collection:collection-2'
      ])
    })

    await expect(store.getState().deleteCollection('collection-1')).resolves.toBe(true)

    expect(collectionsDelete).toHaveBeenCalledWith({ collectionId: 'collection-1' })
    expect(store.getState().collections).toEqual([expect.objectContaining({ id: 'collection-2' })])
    expect(store.getState().worktreesByRepo['repo-1']?.[0]?.collectionIds).toEqual(['collection-2'])
    expect([...store.getState().collapsedGroups]).toEqual(['collection:collection-2'])
    expect(uiSet).toHaveBeenCalledWith({ collapsedGroups: ['collection:collection-2'] })
  })

  it('refuses to create a collection before the catalog host is known', async () => {
    const store = createTestStore()
    await expect(store.getState().createCollection('Early')).resolves.toBeNull()
    expect(collectionsCreate).not.toHaveBeenCalled()
    expect(callRuntimeRpc).not.toHaveBeenCalled()
  })

  it('creates on the catalog host, not the focused one', async () => {
    const store = createTestStore()
    const remote = { ...createCollection({ name: 'Remote', order: 0 }), id: 'remote-1' }
    callRuntimeRpc.mockResolvedValue({ collection: remote })
    store.setState({ collectionsHostId: 'runtime:env1' })

    await expect(store.getState().createCollection('Remote')).resolves.toEqual(remote)

    expect(callRuntimeRpc).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'env1' },
      'collection.create',
      { name: 'Remote' },
      expect.anything()
    )
    expect(collectionsCreate).not.toHaveBeenCalled()
    expect(store.getState().collections).toEqual([remote])
  })

  it('does not append a collection a concurrent catalog load already listed', async () => {
    const store = createTestStore()
    const created = { ...createCollection({ name: 'Raced', order: 0 }), id: 'raced-1' }
    store.setState({ collectionsHostId: 'local' })
    collectionsCreate.mockImplementation(async () => {
      store.setState({ collections: [created] })
      return created
    })

    await store.getState().createCollection('Raced')

    expect(store.getState().collections).toEqual([created])
  })

  it('keeps a create out of a catalog that was replaced while it ran', async () => {
    const store = createTestStore()
    const created = { ...createCollection({ name: 'Old host', order: 0 }), id: 'old-1' }
    store.setState({ collectionsHostId: 'local' })
    collectionsCreate.mockImplementation(async () => {
      store.setState({ collections: [], collectionsHostId: 'runtime:env1' })
      return created
    })

    await expect(store.getState().createCollection('Old host')).resolves.toEqual(created)

    expect(store.getState().collections).toEqual([])
  })
})
