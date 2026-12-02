import { afterEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { NO_REMOVAL_FAILURE_AFFORDANCES } from '@/store/slices/worktrees/teardown/worktree-delete-state-types'
import {
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '../../../../../../shared/file-access/cross-platform-path'
import {
  composeWorktreeHostIdentity,
  getWorktreeHostIdentity
} from '../../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { runWorktreeDeletesInParallel } from './worktree-delete-execution'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn() } }))

const repoId = 'repo'
const runtimeHost = toRuntimeExecutionHostId('runtime')
const sshHost = toSshExecutionHostId('build-box')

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
  it('matches the prior failure check across randomized nested paths on two hosts', async () => {
    let seed = 21229
    const pick = (length: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return Math.floor((seed / 2 ** 32) * length)
    }

    const paths = ['/isolated', '/isolated/nested']
    const roots = ['/repo', 'C:/Work', '//server/share', '//wsl.localhost/Ubuntu/home/dev']
    const segments = ['branch-1', 'branch-10', 'nested', 'Nested', 'café', 'cafe\u0301']
    for (let i = 0; i < 120; i += 1) {
      let path = roots[pick(roots.length)]
      const depth = pick(4)
      for (let level = 0; level < depth; level += 1) {
        path += `/${segments[pick(segments.length)]}`
      }
      paths.push(pick(3) === 0 ? `${path}/` : path)
    }

    const worktrees = [runtimeHost, sshHost].flatMap((hostId) =>
      paths.map((path, index) => makeTarget(path, index, hostId))
    )
    const failures = new Set(
      worktrees
        .filter(({ path, hostId }) =>
          path.startsWith('/isolated')
            ? path.endsWith('/nested') && hostId === runtimeHost
            : pick(3) === 0
        )
        .map(getWorktreeHostIdentity)
    )
    const expectDeleted = new Set<string>()
    const expectToasts = new Set<string>()
    for (const hostId of [runtimeHost, sshHost]) {
      const priorFailures: string[] = []
      const ordered = worktrees
        .filter((worktree) => worktree.hostId === hostId)
        .sort((a, b) => b.path.length - a.path.length)
      for (const worktree of ordered) {
        if (
          priorFailures.some(
            (path) =>
              normalizeRuntimePathForComparison(worktree.path) !==
                normalizeRuntimePathForComparison(path) && isPathInsideOrEqual(worktree.path, path)
          )
        ) {
          continue
        }
        const identity = getWorktreeHostIdentity(worktree)
        if (failures.has(identity)) {
          priorFailures.push(worktree.path)
          expectToasts.add(`delete-worktree-failure:${identity}`)
        } else {
          expectDeleted.add(identity)
        }
      }
    }

    useAppStore.setState({
      worktreesByRepo: { [repoId]: worktrees },
      removeWorktree: async ({ id, executionHostId }) => {
        useAppStore.getState().clearWorktreeDeleteState(id, executionHostId ?? undefined)
        return failures.has(composeWorktreeHostIdentity(executionHostId ?? undefined, id))
          ? {
              ok: false,
              error: 'Removal failed',
              failure: NO_REMOVAL_FAILURE_AFFORDANCES,
              superseded: false
            }
          : { ok: true }
      }
    })
    const removed = await runWorktreeDeletesInParallel(worktrees)

    expect(
      removed.map(({ id, executionHostId }) =>
        composeWorktreeHostIdentity(executionHostId ?? undefined, id)
      )
    ).toEqual(
      worktrees.map(getWorktreeHostIdentity).filter((identity) => expectDeleted.has(identity))
    )
    const toastIds = vi.mocked(toast.error).mock.calls.map(([, options]) => options?.id)
    expect(toastIds.toSorted()).toEqual([...expectToasts].toSorted())
    expect(useAppStore.getState().deleteStateByWorktreeId).toEqual({})
  })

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

    expect(await countFailurePathReads(75, 4)).toBe(149)
    expect(await countFailurePathReads(750, 4)).toBe(1499)
    expect(await countFailurePathReads(75, 8)).toBe(149)
  })
})
