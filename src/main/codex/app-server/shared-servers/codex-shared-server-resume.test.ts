import { afterEach, expect, it, vi } from 'vitest'
import { openCodexThread } from '../../structured/threads/codex-structured-thread-open'
import { chat, fakeCodex, launch, startThread } from './codex-shared-server-pool-fixture'

afterEach(() => {
  vi.useRealTimers()
})

it('keeps an imported conversation on its original thread until an external writer releases it', async () => {
  const { connect } = fakeCodex('ends', 'exited', true, { rejectOtherWriters: true })
  const desktop = await connect(launch())
  const threadId = await startThread(desktop)
  const orca = await connect(launch())
  const waiting = Promise.withResolvers<void>()
  const open = openCodexThread(
    orca,
    { cwd: '/work', resumeThreadId: threadId },
    null,
    new AbortController().signal,
    async () => {
      waiting.resolve()
      return true
    }
  )
  await waiting.promise
  await desktop.request('thread/unsubscribe', { threadId })
  await expect(open).resolves.toMatchObject({ threadId })
})

it('retries a refused resume when the previous lease finishes unloading the thread', async () => {
  vi.useFakeTimers()
  const { servers, pool } = fakeCodex('ends', 'exited', true, { deferUnloads: true })
  const original = await pool.open(launch(), chat().handlers, { sessionId: 'a', skillRoots: [] })
  const threadId = await startThread(original)
  await original.close()

  const replacement = await pool.open(launch(), chat().handlers, {
    sessionId: 'a',
    skillRoots: []
  })
  const resumed = openCodexThread(replacement, { cwd: '/work', resumeThreadId: threadId }, null)
  const opened = resumed.catch((error: unknown) => error)
  const server = servers[0]!
  const attempts = () => server.requests.filter(({ method }) => method === 'thread/resume')
  await vi.advanceTimersByTimeAsync(1)
  expect(attempts()).toHaveLength(1)

  server.finishUnload(threadId)
  await expect(opened).resolves.toMatchObject({ threadId })
  expect(attempts()).toHaveLength(2)
})

it('resumes on a dedicated server after the old shared writer releases', async () => {
  vi.useFakeTimers()
  const { connect, pool, servers } = fakeCodex('later', 'exited', true, {
    deferUnloads: true,
    rejectOtherWriters: true
  })
  const original = await pool.open(launch(), chat().handlers, { sessionId: 'a', skillRoots: [] })
  const threadId = await startThread(original)
  const shared = servers[0]!
  const dedicated = await connect(launch())
  const attempts = () => servers[1]!.requests.filter(({ method }) => method === 'thread/resume')
  shared.handlers.onNotification?.('turn/started', { threadId, turn: { id: 'turn-1' } })

  const releasing = original.close()
  const resumed = openCodexThread(
    dedicated,
    { cwd: '/work', resumeThreadId: threadId },
    null
  ).catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(1)
  expect(attempts()).toHaveLength(1)

  await vi.advanceTimersByTimeAsync(3_000)
  await expect(releasing).resolves.toBe(true)
  expect(attempts()).toHaveLength(1)

  shared.finishUnload(threadId)
  await expect(resumed).resolves.toMatchObject({ threadId })
  expect(attempts()).toHaveLength(2)
})
