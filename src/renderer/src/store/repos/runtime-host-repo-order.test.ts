// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { applyManualRepoOrder } from '../../../../shared/repository/manual-repo-order'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { ManualRepoOrderEntry } from '../../../../shared/ui-chrome/ui-chrome-types'
import { createTestStore } from '../testing/app-store-test-fixture'
import type * as CatalogMerge from './repo-catalog-merge'
import type * as RuntimeRpcCall from '../../runtime/rpc/calls/runtime-rpc-call'
import type * as VisibilitySettings from '../slices/settings/worktree-visibility-owner-settings'

const SERVER = toRuntimeExecutionHostId('macmini')

type FakeServer = {
  order: string[]
  gate: Promise<void> | null
  beforeReorderAnswer: (() => Promise<void>) | null
  hostId: ExecutionHostId
  row: (id: string, executionHostId: ExecutionHostId) => Repo
}

// The server's saved project order, a gate that holds its next list answer back, and what happens
// between saving a reorder and answering it.
const server = vi.hoisted((): FakeServer => ({
  order: [],
  gate: null,
  beforeReorderAnswer: null,
  hostId: 'local',
  row(id, executionHostId) {
    return {
      id,
      path: `/projects/${id}`,
      displayName: id,
      badgeColor: '#000',
      addedAt: 5,
      connectionId: null,
      executionHostId
    }
  }
}))

vi.mock('./repo-catalog-merge', async (importOriginal) => ({
  ...(await importOriginal<typeof CatalogMerge>()),
  fetchRepoCatalogForTarget: async (_target: unknown, reposAtRequest: readonly Repo[]) => {
    // repo.list answers with the order saved when the request reached the server.
    const order = server.order
    await server.gate
    return {
      repos: order.map((id) => server.row(id, server.hostId)),
      projectHostSetupCompatibility: { projects: [], setups: [] },
      hostId: server.hostId,
      reposAtRequest
    }
  }
}))
vi.mock('../../runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeRpcCall>()),
  callRuntimeRpc: async (_target: unknown, method: string, params: { orderedIds: string[] }) => {
    if (method !== 'repo.reorder') {
      throw new Error(`unexpected server call ${method}`)
    }
    server.order = [...params.orderedIds]
    await server.beforeReorderAnswer?.()
    return { status: 'applied' }
  }
}))
vi.mock('../slices/settings/worktree-visibility-owner-settings', async (importOriginal) => ({
  ...(await importOriginal<typeof VisibilitySettings>()),
  readRuntimeWorktreeVisibilitySnapshot: async () => ({
    defaults: undefined,
    sourceDefaultsSupported: false
  })
}))

function entry(repoId: string, hostId: ExecutionHostId): ManualRepoOrderEntry {
  return { hostId, repoId }
}

describe('a server’s project order on a client of that server', () => {
  const saved: ManualRepoOrderEntry[][] = []

  beforeEach(() => {
    server.hostId = SERVER
    server.gate = null
    server.beforeReorderAnswer = null
    saved.length = 0
    vi.stubGlobal('api', {
      ui: {
        set: async (updates: { manualRepoOrder?: ManualRepoOrderEntry[] }) => {
          if (updates.manualRepoOrder) {
            saved.push(updates.manualRepoOrder)
          }
        }
      }
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('follows a reorder another client saved, keeping this client’s own projects in place', async () => {
    const store = createTestStore()
    const order = [
      entry('a', SERVER),
      entry('mine', LOCAL_EXECUTION_HOST_ID),
      entry('b', SERVER),
      entry('c', SERVER)
    ]
    store.setState({
      repos: order.map(({ repoId, hostId }) => server.row(repoId, hostId)),
      manualRepoOrder: order
    })
    // Another client dragged c to the top.
    server.order = ['c', 'a', 'b']

    await store.getState().fetchRuntimeEnvironmentRepos('macmini')

    const expected = [
      entry('c', SERVER),
      entry('mine', LOCAL_EXECUTION_HOST_ID),
      entry('a', SERVER),
      entry('b', SERVER)
    ]
    expect(store.getState().repos.map((repo) => repo.id)).toEqual(['c', 'mine', 'a', 'b'])
    expect(store.getState().manualRepoOrder).toEqual(expected)
    expect(saved).toEqual([expected])
  })

  it('keeps its own drag when a list sent before the drag reached the server arrives after it', async () => {
    const store = createTestStore()
    const order = [entry('a', SERVER), entry('b', SERVER), entry('c', SERVER)]
    store.setState({
      repos: order.map(({ repoId, hostId }) => server.row(repoId, hostId)),
      manualRepoOrder: order
    })
    server.order = ['a', 'b', 'c']
    let release = (): void => {}
    server.gate = new Promise((resolve) => {
      release = resolve
    })
    const refresh = store.getState().fetchRuntimeEnvironmentRepos('macmini')

    await store.getState().reorderRepos(['c', 'a', 'b'])
    release()
    await refresh

    expect(store.getState().repos.map((repo) => repo.id)).toEqual(['c', 'a', 'b'])
    expect(server.order).toEqual(['c', 'a', 'b'])
  })

  it('saves an order that puts a project it never ranked back where it is shown', async () => {
    const store = createTestStore()
    // `mine` and then `b` were added after the last drag, so the saved order has neither.
    const order = [entry('a', SERVER), entry('c', SERVER)]
    const shown = [...order, entry('mine', LOCAL_EXECUTION_HOST_ID), entry('b', SERVER)]
    store.setState({
      repos: shown.map(({ repoId, hostId }) => server.row(repoId, hostId)),
      manualRepoOrder: order
    })
    server.order = ['b', 'a', 'c']

    await store.getState().fetchRuntimeEnvironmentRepos('macmini')

    const { repos, manualRepoOrder } = store.getState()
    expect(repos.map((repo) => repo.id)).toEqual(['b', 'a', 'mine', 'c'])
    expect(applyManualRepoOrder(repos.toReversed(), manualRepoOrder)).toEqual(repos)
  })

  it('takes the order another client saved while the server had not yet answered its own drag', async () => {
    const store = createTestStore()
    const order = [entry('a', SERVER), entry('b', SERVER), entry('c', SERVER)]
    store.setState({
      repos: order.map(({ repoId, hostId }) => server.row(repoId, hostId)),
      manualRepoOrder: order
    })
    server.beforeReorderAnswer = async () => {
      server.order = ['b', 'c', 'a']
      await store.getState().fetchRuntimeEnvironmentRepos('macmini')
    }

    await store.getState().reorderRepos(['c', 'a', 'b'])

    await vi.waitFor(() =>
      expect(store.getState().repos.map((repo) => repo.id)).toEqual(['b', 'c', 'a'])
    )
  })
})
