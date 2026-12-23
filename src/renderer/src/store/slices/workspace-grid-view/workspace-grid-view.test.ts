import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore } from '@/store/testing/app-store-test-fixture'

const STORAGE_KEY = 'orca.workspace-grid-view.v2'
const LEGACY_MEMBERS_KEY = 'orca.workspace-grid-view.members.v1'

function createMemoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial))
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value)
    },
    removeItem: (key: string) => {
      values.delete(key)
    },
    values
  }
}

function makeStore(activeWorktreeId: string | null) {
  const store = createTestStore()
  store.setState({ activeWorktreeId })
  return store
}

describe('createWorkspaceGridViewSlice', () => {
  let storage: ReturnType<typeof createMemoryStorage>
  const saved = () => JSON.parse(storage.values.get(STORAGE_KEY) ?? 'null')
  const save = (memberIds: unknown, hostIdById: unknown = {}) =>
    storage.values.set(STORAGE_KEY, JSON.stringify({ memberIds, hostIdById }))

  beforeEach(() => {
    storage = createMemoryStorage()
    vi.stubGlobal('localStorage', storage)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('starts empty when nothing was saved', () => {
    expect(makeStore('a').getState().workspaceGridViewMemberIds).toEqual([])
  })

  it('adds the active workspace and the chosen one, then saves the grid view', () => {
    const store = makeStore('a')
    store.getState().addWorkspaceToGridView('b')
    expect(store.getState().workspaceGridViewMemberIds).toEqual(['a', 'b'])
    expect(saved()).toEqual({ memberIds: ['a', 'b'], hostIdById: {} })
  })

  it('restores a saved grid view on startup, including one saved before hosts were stored', () => {
    save(['a', 'b', 'c'])
    expect(makeStore('a').getState().workspaceGridViewMemberIds).toEqual(['a', 'b', 'c'])

    storage.values.clear()
    storage.values.set(LEGACY_MEMBERS_KEY, JSON.stringify(['a', 'b']))
    const store = makeStore('a')
    expect(store.getState().workspaceGridViewMemberIds).toEqual(['a', 'b'])
    store.getState().addWorkspaceToGridView('c')
    expect(saved()).toEqual({ memberIds: ['a', 'b', 'c'], hostIdById: {} })
    expect(storage.values.has(LEGACY_MEMBERS_KEY)).toBe(false)
  })

  it('ignores saved grid views that are malformed', () => {
    storage.values.set(STORAGE_KEY, '{not json')
    expect(makeStore('a').getState().workspaceGridViewMemberIds).toEqual([])
    save({ a: 'b' })
    expect(makeStore('a').getState().workspaceGridViewMemberIds).toEqual([])
  })

  it('keeps a one-member selection across a restart', () => {
    const store = makeStore('a')
    store.getState().addWorkspaceToGridView('a')
    expect(saved()).toEqual({ memberIds: ['a'], hostIdById: {} })

    save(['a', 7, 'a'])
    expect(makeStore('a').getState().workspaceGridViewMemberIds).toEqual(['a'])
  })

  it('removes the saved grid view once it drops below two workspaces', () => {
    const store = makeStore('a')
    store.getState().addWorkspaceToGridView('b')
    store.getState().removeWorkspaceFromGridView('b')
    expect(store.getState().workspaceGridViewMemberIds).toEqual([])
    expect(storage.values.has(STORAGE_KEY)).toBe(false)
  })

  it('lets a full grid view of removed workspaces take a new member and saves the pruned list', () => {
    const removed = ['gone-1', 'gone-2', 'gone-3', 'gone-4', 'gone-5', 'gone-6']
    save(removed)
    const store = makeStore('a')
    expect(store.getState().workspaceGridViewMemberIds).toEqual(removed)

    store.getState().addWorkspaceToGridView('b')

    expect(store.getState().workspaceGridViewMemberIds).toEqual(['a', 'b'])
    expect(saved()).toEqual({ memberIds: ['a', 'b'], hostIdById: {} })
  })

  it('keeps working for the session when device storage throws', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
      removeItem: () => {
        throw new Error('blocked')
      }
    })
    const store = makeStore('a')
    store.getState().addWorkspaceToGridView('b')
    expect(store.getState().workspaceGridViewMemberIds).toEqual(['a', 'b'])
  })

  it("keeps each member's host only while it is a member", () => {
    const store = makeStore('a')
    store.getState().addWorkspaceToGridView('b', 'runtime:b')
    store.getState().addWorkspaceToGridView('c')
    store.getState().rememberWorkspaceGridViewHost('a', 'ssh:a')
    store.getState().rememberWorkspaceGridViewHost('outside', 'ssh:x')
    expect(store.getState().workspaceGridViewHostIdById).toEqual({ a: 'ssh:a', b: 'runtime:b' })

    store.getState().removeWorkspaceFromGridView('b')
    expect(store.getState().workspaceGridViewHostIdById).toEqual({ a: 'ssh:a' })
    store.getState().removeWorkspaceFromGridView('c')
    expect(store.getState().workspaceGridViewHostIdById).toEqual({})
    expect(storage.values.has(STORAGE_KEY)).toBe(false)
  })

  it('saves a new member together with its host and restores both after a restart', () => {
    makeStore('a').getState().addWorkspaceToGridView('b', 'runtime:b')
    expect(saved()).toEqual({ memberIds: ['a', 'b'], hostIdById: { b: 'runtime:b' } })

    // Hosts of workspaces that are no longer members, and values that are not hosts, are dropped.
    save(['a', 'b'], { b: 'runtime:b', gone: 'ssh:x', a: 7 })
    expect(makeStore('a').getState().workspaceGridViewHostIdById).toEqual({ b: 'runtime:b' })
  })

  it("keeps another open window's newer members and pins when a stale window writes", () => {
    save(['a', 'b'])
    const first = makeStore('a')
    const stale = makeStore('a')

    first.getState().addWorkspaceToGridView('c', 'runtime:c')
    stale.getState().rememberWorkspaceGridViewHost('b', 'ssh:b')
    stale.getState().addWorkspaceToGridView('d')

    expect(saved()).toEqual({
      memberIds: ['a', 'b', 'c', 'd'],
      hostIdById: { b: 'ssh:b', c: 'runtime:c' }
    })
  })
})
