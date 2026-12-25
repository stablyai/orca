import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { runWorktreeDeletesInParallel } from './worktree-delete-execution'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn() } }))

const repoId = 'repo'
const runtimeHost = toRuntimeExecutionHostId('runtime')

function makeTarget(path: string, id: number, hostId: ExecutionHostId = runtimeHost): Worktree {
  return makeWorktree({
    id: `${repoId}::worktree-${id}`,
    repoId,
    path,
    hostId,
    instanceId: `instance-${id}`
  })
}

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.clearAllMocks()
  vi.useRealTimers()
})

describe('sidebar batch worktree deletion', () => {
  // Guards the quadratic failure scan identified in #54342.
  it('bounds failure-path inspections by batch size at both shallow and deep paths', async () => {
    vi.useFakeTimers()
    const countFailurePathReads = async (count: number, depth: number): Promise<number> => {
      let settling = false
      let pathReads = 0
      let attempts = 0
      const prefix = Array.from({ length: depth - 1 }, (_, i) => `d${i}`).join('/')
      const worktrees = Array.from({ length: count }, (_, i) =>
        makeTarget(`/${prefix}/item-${i}`, i)
      )
      useAppStore.setState({
        worktreesByRepo: { [repoId]: worktrees },
        removeWorktree: async () => {
          attempts += 1
          // The first remote response settles after synchronous dependency planning.
          await Promise.resolve()
          settling = true
          throw new Error('Removal failed')
        }
      })
      const targets = worktrees.map((worktree) => ({
        ...worktree,
        get path() {
          if (settling) {
            pathReads += 1
          }
          return worktree.path
        }
      }))

      expect(await runWorktreeDeletesInParallel(targets)).toEqual([])
      expect(attempts).toBe(count)
      return pathReads
    }

    expect(await countFailurePathReads(75, 4)).toBe(0)
    expect(await countFailurePathReads(750, 4)).toBe(0)
    expect(await countFailurePathReads(75, 8)).toBe(0)
  })
})
