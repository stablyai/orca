// @orca-isolated-worker: the quit hand-off case begins process-wide quit, which never resets.
import { afterEach, expect, it, vi } from 'vitest'
import {
  beginProviderRelayQuit,
  detachProviderRelayForQuit,
  installProviderRelayRoute
} from '../../../provider-relay/app-provider-relays'
import { CodexAppServerTimeoutError } from '../codex-app-server-request-error'
import {
  chat,
  fakeCodex,
  launch,
  startThread,
  withKnownVersion
} from './codex-shared-server-pool-fixture'
import { CodexSharedServerPool } from './codex-shared-server-pool'
import { CodexSharedServerUnanswered } from './codex-shared-server-unanswered'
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

it('bounds rechecks while paused and retires an open only after its reading budget', () => {
  vi.useFakeTimers()
  let pausedSince: number | null = null
  let totalPausedMs = 0
  let reads = 0
  const retired: string[] = []
  const unanswered = new CodexSharedServerUnanswered(
    (method) => retired.push(method),
    () => {
      reads += 1
      return pausedSince === null ? totalPausedMs : performance.now() - pausedSince
    }
  )
  unanswered.watch('thread/start', null, new Promise(() => {}))
  vi.advanceTimersByTime(119_999)
  pausedSince = performance.now()
  const readsBeforePause = reads
  vi.advanceTimersByTime(180_001)
  expect(retired).toEqual([])
  expect(reads - readsBeforePause).toBeLessThanOrEqual(38)

  totalPausedMs = 180_001
  pausedSince = null
  vi.advanceTimersByTime(4_999)
  expect(retired).toEqual([])
  vi.advanceTimersByTime(1)
  expect(retired).toEqual(['thread/start'])
})

it('ends the generic watch after activity even if reading stays paused', async () => {
  vi.useFakeTimers()
  const { pool, servers } = fakeCodex()
  const { connA, connB, threadA } = await openPair(pool)
  await expect(
    connA.request('turn/start', { threadId: threadA, timesOut: true })
  ).rejects.toBeInstanceOf(CodexAppServerTimeoutError)
  await vi.advanceTimersByTimeAsync(119_999)
  connA.pauseReading?.()
  connB.pauseReading?.()
  const server = servers[0]!
  server.handlers.onNotification?.('item/agentMessage/delta', { threadId: threadA, delta: 'ok' })
  expect(server.readingPaused).toBe(true)
  expect(vi.getTimerCount()).toBe(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(vi.getTimerCount()).toBe(0)
  await vi.advanceTimersByTimeAsync(86_400_000)
  expect(vi.getTimerCount()).toBe(0)
  expect(connA.closed).toBe(false)
})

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

it.each(['turn/started', 'approval', 'late error', 'oversized reply'] as const)(
  'keeps the shared server after %s even when turn/start timed out',
  async (evidence) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const { a, b, connA, threadA, threadB } = await openPair(relayedPool(async () => true))
    const relay = scriptedRelays()[0]!
    const answer = Promise.withResolvers<void | { code: number; message: string }>()
    relay.replyAfter = (method) => (method === 'turn/start' ? answer.promise : undefined)
    let callerReplied = false
    const outcome = connA
      .request(
        'turn/start',
        { threadId: threadA },
        {
          onReply: () => {
            callerReplied = true
          }
        }
      )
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
    } else if (evidence === 'oversized reply') {
      await Promise.resolve()
      const turnStartId = relay.requests.length
      relay.channel.emit(
        `{"id":${turnStartId},"result":{"turn":"${'a'.repeat(128 * 1024 * 1024 + 1024)}"}}`
      )
    }
    await vi.advanceTimersByTimeAsync(1_000)
    expect(callerReplied).toBe(false)
    expect(connA.closed).toBe(false)
    expect(a.exits).toEqual([])
    expect(b.exits).toEqual([])
    if (evidence === 'turn/started') {
      const closing = connA.close()
      await vi.waitFor(() => expect(relay.requests).toContain('turn/interrupt'))
      emit('turn/completed', { threadId: threadA, turn: { id: 'started-turn' } })
      await expect(closing).resolves.toBe(true)
    }
    relay.channel.sink().exit({ code: 0, signal: null })
  }
)

it('gives a second turn/start its own deadline even after the older call times out', async () => {
  vi.useFakeTimers()
  const { pool, servers } = fakeCodex()
  const { a, connA, threadA, threadB } = await openPair(pool)
  const first = connA
    .request('turn/start', { threadId: threadA, hang: true })
    .catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(await first).toBeInstanceOf(CodexAppServerTimeoutError)
  await vi.advanceTimersByTimeAsync(5_000)
  servers[0]!.handlers.onNotification?.('turn/started', {
    threadId: threadA,
    turn: { id: 'first' }
  })
  await vi.advanceTimersByTimeAsync(84_000)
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

it('drops watches on failed write and on process exit with no leftover timers', async () => {
  const { connect, servers } = fakeCodex()
  let failWrite = true
  let closes = 0
  const pool = withKnownVersion(
    new CodexSharedServerPool(
      async (spec, handlers) => {
        const transport = await connect(spec, handlers)
        const original = transport.request.bind(transport)
        const originalClose = transport.close.bind(transport)
        transport.close = async () => {
          closes += 1
          return originalClose()
        }
        transport.request = (method, params, options) => {
          if (method === 'turn/start' && failWrite) {
            return Promise.reject(new Error('write EPIPE'))
          }
          return original(method, params, options)
        }
        return transport
      },
      undefined,
      () => undefined
    )
  )
  const { a, connA, threadA } = await openPair(pool)
  vi.useFakeTimers()
  await expect(connA.request('turn/start', { threadId: threadA })).rejects.toThrow('write EPIPE')
  await Promise.resolve()
  expect(vi.getTimerCount()).toBe(0)
  failWrite = false
  void connA
    .request('turn/start', { threadId: threadA, hang: true }, { timeoutMs: null })
    .catch(() => {})
  expect(vi.getTimerCount()).toBe(2)
  servers[0]!.crash()
  expect(a.exits).toEqual([{ message: 'codex crashed', expected: false }])
  expect(closes).toBe(1)
  expect(vi.getTimerCount()).toBe(1)
  await vi.advanceTimersByTimeAsync(120_000)
  expect(closes).toBe(1)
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

it('keeps a newer unanswered retry pending when an older timed-out turn/start replies and completes', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const { connA, threadA } = await openPair(relayedPool(async () => true))
  const relay = scriptedRelays()[0]!
  const replyA = Promise.withResolvers<void>()
  const replyB = Promise.withResolvers<void>()
  let starts = 0
  relay.replyAfter = (method) => {
    if (method !== 'turn/start') {
      return undefined
    }
    starts += 1
    return starts === 1 ? replyA.promise : replyB.promise
  }
  const emit = (method: string, params: unknown) =>
    relay.channel.emit(JSON.stringify({ method, params }))

  const first = connA.request('turn/start', { threadId: threadA }).catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(await first).toBeInstanceOf(CodexAppServerTimeoutError)

  const second = connA.request('turn/start', { threadId: threadA }).catch((error: unknown) => error)
  replyA.resolve()
  await Promise.resolve()
  emit('turn/started', { threadId: threadA, turn: { id: 'turn-a' } })
  emit('turn/completed', { threadId: threadA, turn: { id: 'turn-a' } })

  const closing = connA.close()
  await vi.advanceTimersByTimeAsync(20_000)
  await expect(closing).resolves.toBe(false)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(await second).toBeInstanceOf(Error)
  relay.channel.sink().exit({ code: 0, signal: null })
})

it('bounds transport waiters for heard-but-unanswered turn/starts at 120 s', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const { a, connA, threadA } = await openPair(relayedPool(async () => true))
  const relay = scriptedRelays()[0]!
  const never = Promise.withResolvers<void>()
  relay.replyAfter = (method) => (method === 'turn/start' ? never.promise : undefined)
  const emit = (method: string, params: unknown) =>
    relay.channel.emit(JSON.stringify({ method, params }))

  for (let i = 0; i < 10; i += 1) {
    const req = connA.request('turn/start', { threadId: threadA }).catch(() => {})
    emit('turn/started', { threadId: threadA, turn: { id: `heard-${i}` } })
    emit('turn/completed', { threadId: threadA, turn: { id: `heard-${i}` } })
    await vi.advanceTimersByTimeAsync(30_000)
    await req
  }
  await vi.advanceTimersByTimeAsync(120_000)
  expect(connA.closed).toBe(false)
  expect(a.exits).toEqual([])
  expect(vi.getTimerCount()).toBe(0)
  relay.channel.sink().exit({ code: 0, signal: null })
})

it('never closes a shared server during quit hand-off when open-work read spans 120 s', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const pool = relayedPool(async () => true)
  const { a, b, connA, connB, threadA, threadB } = await openPair(pool)
  const relay = scriptedRelays()[0]!
  const never = Promise.withResolvers<void>()
  const openWork = Promise.withResolvers<void>()
  relay.replyAfter = (method) => {
    if (method === 'turn/start') {
      return never.promise
    }
    if (method === 'thread/loaded/list') {
      return openWork.promise
    }
    return undefined
  }
  const killSpy = vi.spyOn(relay.child, 'kill')
  const timedOut = connA
    .request('turn/start', { threadId: threadA })
    .catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(await timedOut).toBeInstanceOf(CodexAppServerTimeoutError)
  await vi.advanceTimersByTimeAsync(89_000)
  relay.channel.emit(
    JSON.stringify({
      method: 'item/agentMessage/delta',
      params: { threadId: threadB, delta: 'ok' }
    })
  )
  beginProviderRelayQuit()
  await Promise.all([detachProviderRelayForQuit('a', null), detachProviderRelayForQuit('b', null)])
  await vi.advanceTimersByTimeAsync(2_000)
  expect(killSpy).not.toHaveBeenCalled()
  expect(connB.closed).toBe(false)
  expect(a.exits).toEqual([])
  expect(b.exits).toEqual([])
  relay.channel.sink().exit({ code: 0, signal: null })
})
