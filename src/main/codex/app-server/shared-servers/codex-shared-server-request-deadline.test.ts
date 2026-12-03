import { afterEach, expect, it, vi } from 'vitest'
import { chat, fakeCodex, launch, startThread } from './codex-shared-server-pool-fixture'

afterEach(() => {
  vi.useRealTimers()
})

it.each(['silent', 'sibling traffic'])(
  'bounds an unanswered open and drains the server with %s',
  async (traffic) => {
    vi.useFakeTimers()
    const { servers, pool } = fakeCodex()
    const a = chat()
    const b = chat()
    const connA = await pool.open(launch(), a.handlers, { sessionId: 'a', skillRoots: [] })
    const connB = await pool.open(launch(), b.handlers, { sessionId: 'b', skillRoots: [] })
    const threadB = await startThread(connB)
    const server = servers[0]!
    server.handlers.onNotification?.('turn/started', { threadId: threadB, turn: { id: 'b' } })
    const opening = connA.request('thread/start', { holdOpen: true }, { timeoutMs: null })
    const failed = expect(opening).rejects.toThrow('thread/start exceeded 120000ms')
    await vi.advanceTimersByTimeAsync(119_999)
    if (traffic === 'sibling traffic') {
      server.handlers.onNotification?.('item/agentMessage/delta', { threadId: threadB })
    }
    const joinedBeforeDeadline = await pool.open(launch(), chat().handlers, {
      sessionId: 'before',
      skillRoots: []
    })
    expect(joinedBeforeDeadline.pid).toBe(connB.pid)
    await joinedBeforeDeadline.close()
    await vi.advanceTimersByTimeAsync(1)
    await failed

    const connC = await pool.open(launch(), chat().handlers, { sessionId: 'c', skillRoots: [] })
    expect(connC.pid).not.toBe(connB.pid)
    await expect(connB.request('account/read')).resolves.toEqual({})
    expect(b.exits).toEqual([])
    server.releaseOpen()
    expect(server.requests).toContainEqual({
      method: 'thread/unsubscribe',
      params: { threadId: 'thread-2' }
    })
    await connA.close()
    expect(b.exits).toEqual([])
    expect(server.requests).not.toContainEqual({
      method: 'turn/interrupt',
      params: { threadId: threadB, turnId: 'b' }
    })
    server.handlers.onNotification?.('turn/completed', { threadId: threadB, turn: { id: 'b' } })
    await connB.close()
    expect(b.exits.map((exit) => exit.expected)).toEqual([true])
  }
)

it('retires a drained server once its last sibling leaves with an earlier close unproven', async () => {
  vi.useFakeTimers()
  const { pool } = fakeCodex()
  const a = chat()
  const connA = await pool.open(launch(), a.handlers, { sessionId: 'a', skillRoots: [] })
  const connB = await pool.open(launch(), chat().handlers, { sessionId: 'b', skillRoots: [] })
  const threadA = await startThread(connA)
  const turn = connA.request('turn/start', { threadId: threadA, hang: true }, { timeoutMs: null })
  const failed = expect(turn).rejects.toThrow('turn/start exceeded 120000ms')
  await vi.advanceTimersByTimeAsync(120_000)
  await failed
  const closing = connA.close()
  await vi.advanceTimersByTimeAsync(5_000)
  await expect(closing).resolves.toBe(false)
  expect(a.exits).toEqual([])
  expect(connB.closed).toBe(false)
  await connB.close()
  expect(a.exits.map((exit) => exit.expected)).toEqual([true])
})
