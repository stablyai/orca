import { expect, it } from 'vitest'
import { openCodexThread } from '../../structured/threads/codex-structured-thread-open'
import { toCodexAppServerResponseError } from '../codex-app-server-request-error'
import { chat, fakeCodex, launch, startThread } from './codex-shared-server-pool-fixture'

// Codex 0.174's reply once saving a thread failed while closing it.
const stuckWriterError = (threadId: string) =>
  toCodexAppServerResponseError('thread/resume', {
    code: -32603,
    message: `error resuming thread: Fatal error: Failed to initialize session: invalid thread-store request: thread ${threadId} already has a live local writer`
  })

it('drains the server stuck on a conversation without interrupting its other chat', async () => {
  const { pool, servers } = fakeCodex('ends', 'exited', true, {
    deferUnloads: true,
    rejectOtherWriters: true
  })
  const open = (sessionId: string) =>
    pool.open(launch(), chat().handlers, { sessionId, skillRoots: [] })
  const original = await open('a')
  const neighbor = await open('b')
  const threadId = await startThread(original)
  await startThread(neighbor)
  const stuck = servers[0]!
  await original.close()
  // Codex reports the thread closed although its writer stays.
  stuck.handlers.onNotification?.('thread/closed', { threadId })
  const resume = { cwd: '/work', resumeThreadId: threadId, supersedeIfUnsaved: true }

  const reopened = await open('a')
  expect(servers).toHaveLength(1)
  await expect(
    openCodexThread(
      {
        request: () => Promise.reject(stuckWriterError(threadId)),
        markOutdated: reopened.markOutdated
      },
      resume,
      null
    )
  ).rejects.toMatchObject({ reason: 'conversationHeldByOrcaServer' })
  await reopened.close()

  const fresh = await open('a')
  expect(servers).toHaveLength(2)
  await expect(openCodexThread(fresh, resume, null)).rejects.toMatchObject({
    reason: 'conversationHeldByOrcaServer'
  })
  expect(neighbor.closed).toBe(false)

  await neighbor.close()
  await new Promise(setImmediate)
  // The stuck server has exited, so a writer that remains is not Orca's.
  await expect(openCodexThread(fresh, resume, null)).rejects.toMatchObject({
    reason: 'conversationOpenElsewhere'
  })
  stuck.finishUnload(threadId)
  await expect(openCodexThread(fresh, resume, null)).resolves.toMatchObject({ threadId })
  await fresh.close()
})

it('leaves the server alone when the refusal names another thread', async () => {
  const failure = stuckWriterError('other-thread')
  let outdated = false
  await expect(
    openCodexThread(
      {
        request: () => Promise.reject(failure),
        markOutdated: () => {
          outdated = true
        }
      },
      { cwd: '/work', resumeThreadId: 'saved-thread' },
      null
    )
  ).rejects.toBe(failure)
  expect(outdated).toBe(false)
})
