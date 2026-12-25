import { afterEach, describe, expect, test, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { removeOrphanProjectState } from './orphan-project-removal'

type Row = { id: string }
type FakeState = {
  worktreesByRepo: Record<string, Row[]>
  detectedWorktreesByRepo: Record<string, never>
  filterRepoIds: string[]
  sortEpoch: number
  removeWorktree: (target: Row) => Promise<{ ok: true }>
}
type Args = Parameters<typeof removeOrphanProjectState>

function makeStore(initial: string[], publishDuringForget: Record<string, string>) {
  const publish = (id: string): void => {
    state.worktreesByRepo = { orphan: [...(state.worktreesByRepo.orphan ?? []), { id }] }
  }
  const forgotten: string[] = []
  const state: FakeState = {
    worktreesByRepo: { orphan: initial.map((id) => ({ id })) },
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
      state.worktreesByRepo = {
        orphan: state.worktreesByRepo.orphan.filter((w) => w.id !== target.id)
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

    expect(store.state.worktreesByRepo).toEqual({ orphan: [] })
    expect(store.state.filterRepoIds).toEqual(['orphan'])
  })
})
