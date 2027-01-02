// Perf contract (#69567): open inner repos of a paired computer share two places in the browser too,
// so a read that gets no answer leaves its place to the next after 15 seconds.
import { afterEach, expect, it, vi } from 'vitest'
import { RuntimeRpcCallQueuePool } from '#shared/remote-runtime/rpc/runtime-rpc-call-queue'

const started = vi.hoisted((): string[] => [])

vi.mock('../../runtime/client/web-runtime-calls', () => ({
  assertEnvironmentPairing: () => {},
  pinnedWebSubscriptionOptions: () => ({})
}))
vi.mock('../../runtime/client/web-runtime-session', () => ({
  resolveEnvironment: (id: string) => ({ id }),
  getClientForEnvironment: () => ({
    subscribe: async (
      _method: string,
      { submodulePath }: { submodulePath: string },
      { onResponse }: { onResponse: (response: unknown) => void }
    ) => {
      started.push(submodulePath)
      if (!submodulePath.startsWith('stuck')) {
        queueMicrotask(() => onResponse({ ok: true, result: {} }))
      }
      return { requestId: 'read', unsubscribe: () => {}, sendBinary: () => false }
    }
  }),
  manuallyDisconnectedEnvironmentIds: new Set(),
  manuallyDisconnectedResponse: () => ({}),
  runtimeCallQueuePool: new RuntimeRpcCallQueuePool(),
  updateEnvironmentFromResponse: () => {}
}))

const { createWebRuntimeEnvironmentSubscriber } = await import('./web-runtime-subscription')

afterEach(() => void vi.useRealTimers())

it('gives the places of two stuck reads to the next ones', async () => {
  vi.useFakeTimers()
  const subscribe = createWebRuntimeEnvironmentSubscriber(new Map())
  const events: string[] = []
  for (const path of ['stuck-1', 'stuck-2', 'next-1', 'next-2']) {
    void subscribe(
      {
        selector: 'paired',
        method: 'git.submoduleStatus',
        params: { submodulePath: path, uncommittedOnly: true },
        timeoutMs: 150_000
      },
      {
        onResponse: () => events.push(`${path} answered`),
        onError: ({ code }) => events.push(`${path} ${code}`)
      }
    )
  }
  await vi.advanceTimersByTimeAsync(14_000)
  expect(started).toEqual(['stuck-1', 'stuck-2'])
  await vi.advanceTimersByTimeAsync(1_000)
  expect(started).toEqual(['stuck-1', 'stuck-2', 'next-1', 'next-2'])
  await vi.advanceTimersByTimeAsync(150_000)
  expect(events.toSorted()).toEqual([
    'next-1 answered',
    'next-2 answered',
    'stuck-1 runtime_timeout',
    'stuck-2 runtime_timeout'
  ])
})
