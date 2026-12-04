import { afterEach, expect, it, vi } from 'vitest'
import { chat, fakeCodex, launch, startThread } from './codex-shared-server-pool-fixture'

afterEach(() => {
  vi.useRealTimers()
})

it('releases a lease with no sibling after an unanswered send without waiting for idle stop', async () => {
  vi.useFakeTimers()
  const { pool, servers } = fakeCodex()
  const a = chat()
  const conn = await pool.open(launch(), a.handlers, { sessionId: 'a', skillRoots: [] })
  const threadId = await startThread(conn)

  await expect(conn.request('turn/start', { threadId, timesOut: true })).rejects.toThrow('exceeded')
  await expect(conn.request('turn/start', { threadId })).rejects.toThrow('connection is closed')
  await vi.advanceTimersByTimeAsync(5_000)

  expect(a.exits).toHaveLength(1)
  expect(conn.closeResult).toEqual({ root: 'exited', tree: 'exited' })
  expect(servers[0]!.requests.filter((request) => request.method === 'turn/start')).toHaveLength(1)

  const reopened = await pool.open(launch(), chat().handlers, { sessionId: 'a', skillRoots: [] })
  expect(reopened.pid).not.toBe(conn.pid)
  await expect(reopened.request('thread/resume', { threadId })).resolves.toEqual({
    thread: { id: threadId }
  })
})

it('fences the timed-out lease until its late turn is proven stopped and leaves its sibling running', async () => {
  vi.useFakeTimers()
  const { pool, servers } = fakeCodex()
  const a = chat()
  const b = chat()
  const connA = await pool.open(launch(), a.handlers, { sessionId: 'a', skillRoots: [] })
  const connB = await pool.open(launch(), b.handlers, { sessionId: 'b', skillRoots: [] })
  const threadA = await startThread(connA)
  const threadB = await startThread(connB)
  const server = servers[0]!
  server.handlers.onNotification?.('turn/started', { threadId: threadB, turn: { id: 'sibling' } })

  await expect(connA.request('turn/start', { threadId: threadA, timesOut: true })).rejects.toThrow(
    'exceeded'
  )
  await vi.advanceTimersByTimeAsync(5_000)
  expect(a.exits).toEqual([])
  await expect(connA.request('turn/start', { threadId: threadA })).rejects.toThrow(
    'connection is closed'
  )
  await expect(connB.request('account/read')).resolves.toEqual({})

  const late = { threadId: threadA, turn: { id: 'late' } }
  server.handlers.onNotification?.('turn/started', late)
  await vi.advanceTimersByTimeAsync(0)

  expect(a.notifications).toContainEqual({ method: 'turn/started', params: late })
  expect(a.exits).toHaveLength(1)
  expect(server.requests.filter((request) => request.method === 'turn/interrupt')).toEqual([
    { method: 'turn/interrupt', params: { threadId: threadA, turnId: 'late' } }
  ])
  await expect(connB.request('account/read')).resolves.toEqual({})
  expect(b.exits).toEqual([])
})
