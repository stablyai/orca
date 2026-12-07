import { afterEach, expect, it, vi } from 'vitest'
import { installProviderRelayRoute } from '../../../provider-relay/app-provider-relays'
import { CodexAppServerTimeoutError } from '../codex-app-server-request-error'
import {
  chat,
  fakeCodex,
  launch,
  startThread,
  withKnownVersion
} from './codex-shared-server-pool-fixture'
import { CodexSharedServerPool } from './codex-shared-server-pool'
import {
  relayedPool,
  resetScriptedRelays,
  scriptedRelays
} from './codex-shared-server-relayed.test-fixture'

vi.mock('../codex-app-server-relay', async (original) =>
  (await import('./codex-shared-server-relayed.test-fixture')).withScriptedRelay(await original())
)

afterEach(() => {
  installProviderRelayRoute(null)
  resetScriptedRelays()
  vi.useRealTimers()
})

async function openPair(pool: CodexSharedServerPool) {
  const a = chat()
  const b = chat()
  const connA = await pool.open(launch(), a.handlers, { sessionId: 'a', skillRoots: [] })
  const connB = await pool.open(launch(), b.handlers, { sessionId: 'b', skillRoots: [] })
  return {
    a,
    b,
    connA,
    connB,
    threadA: await startThread(connA),
    threadB: await startThread(connB)
  }
}

it.each(['turn/start', 'thread/resume'])(
  'retires an unanswered %s while another chat streams and reopens on a new server',
  async (method) => {
    vi.useFakeTimers()
    const { pool, servers } = fakeCodex()
    const { a, b, connA, threadA, threadB } = await openPair(pool)
    const threadId = method === 'turn/start' ? threadA : 'saved-thread'
    const pending = connA.request(
      method,
      { threadId, hang: true, holdOpen: true },
      { timeoutMs: null }
    )
    const outcome = pending.catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(60_000)
    servers[0]!.handlers.onNotification?.('item/agentMessage/delta', { threadId: threadB })
    await vi.advanceTimersByTimeAsync(59_999)
    servers[0]!.handlers.onNotification?.('item/agentMessage/delta', { threadId: threadB })
    expect(a.exits).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(a.exits).toEqual([{ message: 'closed', expected: false }])
    expect(b.exits).toEqual([{ message: 'closed', expected: false }])
    expect(await outcome).toBeInstanceOf(Error)
    const next = await pool.open(launch(), chat().handlers, { sessionId: 'a', skillRoots: [] })
    expect(next.pid).toBe(5001)
    await expect(next.request('thread/resume', { threadId })).resolves.toEqual({
      thread: { id: threadId }
    })
  }
)

it.each(['turn/started', 'approval', 'late error'] as const)(
  'keeps the shared server after %s even when turn/start timed out',
  async (evidence) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { a, b, connA, threadA, threadB } = await openPair(relayedPool(async () => true))
    const relay = scriptedRelays()[0]!
    const answer = Promise.withResolvers<{ code: number; message: string }>()
    relay.replyAfter = (method) => (method === 'turn/start' ? answer.promise : undefined)
    const outcome = connA
      .request('turn/start', { threadId: threadA })
      .catch((error: unknown) => error)
    const emit = (method: string, params: unknown, id?: number) =>
      relay.channel.emit(JSON.stringify({ method, params, id }))

    await vi.advanceTimersByTimeAsync(5_000)
    if (evidence === 'turn/started') {
      emit('turn/started', { threadId: threadA, turn: { id: 'started-turn' } })
    } else if (evidence === 'approval') {
      emit('item/commandExecution/requestApproval', { threadId: threadA }, 500)
    }
    await vi.advanceTimersByTimeAsync(25_000)
    expect(await outcome).toBeInstanceOf(CodexAppServerTimeoutError)
    await vi.advanceTimersByTimeAsync(30_000)
    emit('item/agentMessage/delta', { threadId: threadB, delta: 'still ' })
    await vi.advanceTimersByTimeAsync(59_000)
    emit('item/agentMessage/delta', { threadId: threadB, delta: 'running' })
    if (evidence === 'late error') {
      answer.resolve({ code: -32602, message: 'Turn refused' })
    }
    await vi.advanceTimersByTimeAsync(1_000)
    expect(connA.closed).toBe(false)
    expect(a.exits).toEqual([])
    expect(b.exits).toEqual([])
    relay.channel.sink().exit({ code: 0, signal: null })
  }
)

it('gives a second turn/start its own deadline even after the older call times out', async () => {
  vi.useFakeTimers()
  const { pool, servers } = fakeCodex()
  const { a, connA, threadA, threadB } = await openPair(pool)
  const first = connA.request('turn/start', { threadId: threadA, timesOut: true })
  await expect(first).rejects.toBeInstanceOf(CodexAppServerTimeoutError)
  await vi.advanceTimersByTimeAsync(5_000)
  servers[0]!.handlers.onNotification?.('turn/started', {
    threadId: threadA,
    turn: { id: 'first' }
  })
  await vi.advanceTimersByTimeAsync(114_000)
  void connA.request('turn/start', { threadId: threadA, hang: true }).catch(() => {})
  await vi.advanceTimersByTimeAsync(1_000)
  expect(a.exits).toEqual([])
  servers[0]!.handlers.onNotification?.('item/agentMessage/delta', { threadId: threadB })
  await vi.advanceTimersByTimeAsync(119_000)
  expect(a.exits).toEqual([{ message: 'closed', expected: false }])
})

it('keeps a server that answers a thread open before the retirement deadline', async () => {
  vi.useFakeTimers()
  const { pool, servers } = fakeCodex()
  const { a, connA, threadB } = await openPair(pool)
  const pending = connA.request(
    'thread/resume',
    { threadId: 'late', holdOpen: true },
    { timeoutMs: null }
  )
  await vi.advanceTimersByTimeAsync(60_000)
  servers[0]!.handlers.onNotification?.('item/agentMessage/delta', { threadId: threadB })
  await vi.advanceTimersByTimeAsync(59_000)
  servers[0]!.releaseOpen()
  await expect(pending).resolves.toEqual({ thread: { id: 'late' } })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(a.exits).toEqual([])
  expect(vi.getTimerCount()).toBe(0)
})

it('clears both watchdog timers when closing a silent process that never reports exit', async () => {
  vi.useFakeTimers()
  const { connect, servers } = fakeCodex()
  let closes = 0
  const pool = withKnownVersion(
    new CodexSharedServerPool(
      async (spec, handlers) => {
        const transport = await connect(spec, handlers)
        transport.close = async () => {
          closes += 1
          servers[0]!.closeTransport()
          return false
        }
        return transport
      },
      undefined,
      () => undefined
    )
  )
  const { a, connA, threadA } = await openPair(pool)
  void connA.request('turn/start', { threadId: threadA, hang: true }).catch(() => {})
  await vi.advanceTimersByTimeAsync(120_000)
  expect(closes).toBe(1)
  expect(a.exits).toEqual([])
  expect(vi.getTimerCount()).toBe(0)
})
