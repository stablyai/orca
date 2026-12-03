import { afterEach, expect, it, vi } from 'vitest'
import { openCodexThread } from '../../structured/threads/codex-structured-thread-open'
import { chat, fakeCodex, launch, startThread } from './codex-shared-server-pool-fixture'

afterEach(() => {
  vi.useRealTimers()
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
