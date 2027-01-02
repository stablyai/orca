import { afterEach, describe, expect, test, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { buildProjectSections } from '#shared/sidebar-list/sections/project-section-grouping'
import { removeOrphanProjectState } from './orphan-project-removal'

type Row = {
  id: string
  repoId: string
  lastActivityAt?: number
  hostId?: string
  runtimeOwnerEnvironmentId?: string
}
type FakeState = {
  worktreesByRepo: Record<string, Row[]>
  detectedWorktreesByRepo: Record<string, { worktrees: Row[] }>
  filterRepoIds: string[]
  sortEpoch: number
  removeWorktree: (target: { id: string; executionHostId: string }) => Promise<{ ok: true }>
}
type Args = Parameters<typeof removeOrphanProjectState>

function makeStore(initial: string[], publishDuringForget: Record<string, string>) {
  const publish = (id: string): void => {
    state.worktreesByRepo = {
      orphan: [...(state.worktreesByRepo.orphan ?? []), { id, repoId: 'orphan' }]
    }
  }
  const forgotten: string[] = []
  const state: FakeState = {
    worktreesByRepo: { orphan: initial.map((id) => ({ id, repoId: 'orphan' })) },
    detectedWorktreesByRepo: {},
    filterRepoIds: ['orphan'],
    sortEpoch: 0,
    removeWorktree: async (target) => {
      forgotten.push(target.id)
      await Promise.resolve()
      const published = publishDuringForget[target.id]
      if (published) {
        publish(published)
      }
      const survives = (row: Row): boolean =>
        row.id !== target.id || (row.hostId ?? LOCAL_EXECUTION_HOST_ID) !== target.executionHostId
      state.worktreesByRepo = { orphan: state.worktreesByRepo.orphan.filter(survives) }
      const detected = state.detectedWorktreesByRepo.orphan
      if (detected) {
        state.detectedWorktreesByRepo = {
          orphan: { worktrees: detected.worktrees.filter(survives) }
        }
      }
      return { ok: true }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the removal only reads the fields FakeState carries.
  const get = (() => state) as unknown as Args[1]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the removal only patches the fields FakeState carries.
  const set = ((patch: unknown) => {
    Object.assign(state, typeof patch === 'function' ? patch(state) : patch)
  }) as unknown as Args[0]
  return { get, set, publish, forgotten, state }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('removeOrphanProjectState', () => {
  test('tears down worktrees a refresh publishes between and during the forget passes', async () => {
    const store = makeStore(['a'], { late: 'later' })
    vi.stubGlobal('window', {
      api: { repos: { removeForHost: vi.fn(async () => store.publish('late')) } }
    })

    await removeOrphanProjectState(store.set, store.get, 'orphan', LOCAL_EXECUTION_HOST_ID)

    expect(store.forgotten).toEqual(['a', 'late', 'later'])
    expect(store.state.worktreesByRepo).toEqual({})
  })

  test('keeps the orphan visible when host persistence rejects', async () => {
    const store = makeStore(['a'], {})
    vi.stubGlobal('window', {
      api: {
        repos: {
          removeForHost: vi.fn(async () => {
            throw new Error('write failed')
          })
        }
      }
    })

    await expect(
      removeOrphanProjectState(store.set, store.get, 'orphan', LOCAL_EXECUTION_HOST_ID)
    ).rejects.toThrow('write failed')

    expect(store.state.worktreesByRepo.orphan).toEqual([{ id: 'a', repoId: 'orphan' }])
    expect(store.state.filterRepoIds).toEqual(['orphan'])
    const sections = buildProjectSections({
      items: store.state.worktreesByRepo.orphan,
      repoIdOf: (item) => item.repoId,
      repoMap: new Map(),
      projectIndex: null,
      placeholderRepoIds: store.state.filterRepoIds,
      repoOrder: undefined,
      projectOrderBy: 'manual'
    })
    expect(sections).toHaveLength(1)
    expect(sections[0][1].repoIds).toEqual(new Set(['orphan']))
  })

  test('restores the project filter after a failed removal only if it was set at the start', async () => {
    const failedRemovalFilter = async (before: string[]): Promise<string[]> => {
      const store = makeStore(['a'], {})
      store.state.filterRepoIds = before
      const removeForHost = async () => {
        // A catalog refresh during removal drops ids it has no project for.
        store.state.filterRepoIds = store.state.filterRepoIds.filter((id) => id !== 'orphan')
        throw new Error('write failed')
      }
      vi.stubGlobal('window', { api: { repos: { removeForHost } } })
      await expect(
        removeOrphanProjectState(store.set, store.get, 'orphan', LOCAL_EXECUTION_HOST_ID)
      ).rejects.toThrow('write failed')
      return store.state.filterRepoIds
    }

    expect(await failedRemovalFilter([])).toEqual([])
    expect(await failedRemovalFilter(['other'])).toEqual(['other'])
    expect(await failedRemovalFilter(['other', 'orphan'])).toEqual(['other', 'orphan'])
  })

  test.each(['before', 'during'])(
    "restores the host's rows after a failed removal beside same-id rows another host listed %s it",
    async (listed) => {
      const store = makeStore([], {})
      const local = { id: 'a', repoId: 'orphan' }
      const twin = { id: 'a', repoId: 'orphan', hostId: 'ssh:box' }
      const publish = (rows: Row[]): void => {
        store.state.worktreesByRepo = { orphan: rows }
        store.state.detectedWorktreesByRepo = { orphan: { worktrees: rows } }
      }
      publish(listed === 'before' ? [local, twin] : [local])
      const removeForHost = async () => {
        publish([twin])
        throw new Error('write failed')
      }
      vi.stubGlobal('window', { api: { repos: { removeForHost } } })

      await expect(
        removeOrphanProjectState(store.set, store.get, 'orphan', LOCAL_EXECUTION_HOST_ID)
      ).rejects.toThrow('write failed')

      expect(store.state.worktreesByRepo.orphan).toEqual([twin, local])
      expect(store.state.detectedWorktreesByRepo.orphan.worktrees).toEqual([twin, local])
    }
  )

  const registered = { ok: true, result: { repo: { id: 'orphan' } } }
  const refusal = (code: string) => ({ ok: false, error: { code, message: code } })
  test.each([
    ['still registers it', 'runtime:env-1', undefined, registered, false],
    ['registers it over its own SSH host', 'ssh:box', 'env-1', registered, false],
    ['is too old to answer', 'runtime:env-1', undefined, refusal('method_not_found'), false],
    ['cannot be reached', 'runtime:env-1', undefined, refusal('remote_runtime_unavailable'), false],
    ['no longer has it', 'runtime:env-1', undefined, refusal('repo_not_found'), true]
  ] as const)(
    'forgets a project only when its server confirms it is gone: %s',
    async (_name, hostId, runtimeOwnerEnvironmentId, reply, removed) => {
      const store = makeStore([], {})
      const row = { id: 'a', repoId: 'orphan', hostId, runtimeOwnerEnvironmentId }
      store.state.worktreesByRepo = { orphan: [row] }
      const call = async ({ method }: { method: string }) =>
        method === 'status.get'
          ? createCompatibleRuntimeStatusResponse()
          : { id: method, _meta: { runtimeId: 'runtime-1' }, ...reply }
      vi.stubGlobal('window', {
        api: { repos: { removeForHost: async () => {} }, runtimeEnvironments: { call } }
      })

      const outcome = await removeOrphanProjectState(store.set, store.get, 'orphan', hostId).then(
        () => 'removed',
        () => 'refused'
      )

      expect(outcome).toBe(removed ? 'removed' : 'refused')
      expect(store.forgotten).toEqual(removed ? ['a'] : [])
      expect(store.state.worktreesByRepo).toEqual(removed ? {} : { orphan: [row] })
    }
  )
})
