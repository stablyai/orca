import { afterEach, expect, it, vi } from 'vitest'
import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeWorktreePsResult } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import type { WithAnnotatedHostScope } from '../hosts/omitted-host-scope-selectors'
import {
  readPairedRowsUntilFound,
  readWorktreePsAcrossServers,
  serverRows,
  type PairedWorktreePsClient,
  type ServerRowsDependencies,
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

function pairedClient(): PairedWorktreePsClient {
  return {
    call: async () => ({
      id: 'paired-worktree-ps',
      ok: true,
      result: { worktrees: [], totalCount: 0, truncated: false },
      _meta: { runtimeId: 'paired' }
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
        signal.addEventListener(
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

it.each([
  { found: 'all', secondAnswersMs: 40_000, waitedMs: 10, drops: 1 },
  { found: 'maybe-ambiguous', secondAnswersMs: 2_000, waitedMs: 2_000, drops: 0 },
  { found: 'maybe-ambiguous', secondAnswersMs: 40_000, waitedMs: 15_000, drops: 1 },
  { found: 'none', secondAnswersMs: 40_000, waitedMs: 40_000, drops: 0 }
] as const)(
  'waits $waitedMs ms for a server answering at $secondAnswersMs ms once the first finds $found',
  async ({ found, secondAnswersMs, waitedMs, drops }) => {
    vi.useFakeTimers()
    const startedAt = Date.now()
    const answersAt = new Map<ExecutionHostId, number>([
      ['runtime:00000000-0000-4000-8000-000000000001', 10],
      ['runtime:00000000-0000-4000-8000-000000000002', secondAnswersMs]
    ])
    let dropped = 0
    const pending = readPairedRowsUntilFound(
      [...answersAt.keys()],
      {},
      () => found,
      async (hostId, _params, signal) =>
        await new Promise((resolve) => {
          // ast-grep-ignore: test-no-real-time-wait -- runs under vi.useFakeTimers; the answers arrive in fake time
          const timer = setTimeout(
            () => resolve({ worktrees: [], totalCount: 0, truncated: false }),
            answersAt.get(hostId)
          )
          signal.addEventListener('abort', () => {
            clearTimeout(timer)
            dropped += hostId.endsWith('2') && Date.now() - startedAt < secondAnswersMs ? 1 : 0
            resolve(null)
          })
        })
    ).then(() => Date.now() - startedAt)

    await vi.runAllTimersAsync()

    expect(await pending).toBe(waitedMs)
    expect(dropped).toBe(drops)
  }
)

it('covers a slow paired environment lookup with the listing budget', async () => {
  vi.useFakeTimers()
  const hostId = 'runtime:00000000-0000-4000-8000-000000000003'
  let resolveLookup!: (environmentId: string) => void
  const lookup = new Promise<string>((resolve) => {
    resolveLookup = resolve
  })
  let entered!: () => void
  const enteredLookup = new Promise<void>((resolve) => {
    entered = resolve
  })
  let clientCreated = false
  const dependencies: ServerRowsDependencies = {
    findEnvironmentId: async () => {
      entered()
      return await lookup
    },
    createClient: () => {
      clientCreated = true
      return pairedClient()
    }
  }
  const pending = readWorktreePsAcrossServers(
    localClient(hostId),
    {},
    async (host, params, signal) => await serverRows(host, params, signal, dependencies)
  )

  await enteredLookup
  await vi.advanceTimersByTimeAsync(WORKTREE_PS_PAIRED_READ_TIMEOUT_MS)

  expect((await pending).result.hostScope?.omittedHostIds).toEqual([hostId])
  resolveLookup('environment-1')
  await Promise.resolve()
  expect(clientCreated).toBe(false)
})
