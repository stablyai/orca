import { afterEach, expect, it, vi } from 'vitest'
import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeWorktreePsResult } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import type { WithAnnotatedHostScope } from '../hosts/omitted-host-scope-selectors'
import {
  readWorktreePsAcrossServers,
  WORKTREE_PS_PAIRED_READ_TIMEOUT_MS
} from './worktree-ps-fleet'

type FleetResult = WithAnnotatedHostScope<RuntimeWorktreePsResult>
type WorktreePsClient = {
  call(
    method: 'worktree.ps',
    params: Record<string, never>
  ): Promise<RuntimeRpcSuccess<FleetResult>>
}

function localClient(hostId: ExecutionHostId): WorktreePsClient {
  return {
    call: async () => ({
      id: 'local-worktree-ps',
      ok: true,
      result: {
        worktrees: [],
        totalCount: 0,
        truncated: false,
        hostScope: { hostIds: ['local'], omittedHostIds: [hostId] }
      },
      _meta: { runtimeId: 'local' }
    })
  }
}

afterEach(() => {
  vi.useRealTimers()
})

it('returns a stalled paired listing within its budget and stops staged reads', async () => {
  vi.useFakeTimers()
  const hostId = 'runtime:00000000-0000-4000-8000-000000000000'
  const partRead = vi.fn()
  const close = vi.fn()
  let entered!: () => void
  const reading = new Promise<void>((resolve) => {
    entered = resolve
  })
  const result = readWorktreePsAcrossServers(
    localClient(hostId),
    {},
    async (_host, _params, signal) => {
      partRead()
      entered()
      return await new Promise<RuntimeWorktreePsResult | null>((resolve) => {
        signal?.addEventListener(
          'abort',
          () => {
            close()
            resolve(null)
          },
          { once: true }
        )
      })
    }
  )

  await reading
  await vi.advanceTimersByTimeAsync(WORKTREE_PS_PAIRED_READ_TIMEOUT_MS)

  expect((await result).result.hostScope?.omittedHostIds).toEqual([hostId])
  expect(partRead).toHaveBeenCalledTimes(1)
  expect(close).toHaveBeenCalledTimes(1)
})

it('keeps an explicit paired selector read unbounded through a slow peer', async () => {
  vi.useFakeTimers()
  const hostId = 'runtime:00000000-0000-4000-8000-000000000001'
  let release!: (rows: RuntimeWorktreePsResult) => void
  const rows = new Promise<RuntimeWorktreePsResult>((resolve) => {
    release = resolve
  })
  const pending = readWorktreePsAcrossServers(
    localClient(hostId),
    {},
    async () => await rows,
    false
  )

  await vi.advanceTimersByTimeAsync(2_000)
  release({ worktrees: [], totalCount: 0, truncated: false })

  expect((await pending).result.hostScope?.omittedHostIds).toEqual([])
})
