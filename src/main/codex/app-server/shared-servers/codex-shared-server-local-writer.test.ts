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

it('drains a stuck server and blames it for every chat it closed, without interrupting its open one', async () => {
  const { pool, servers } = fakeCodex('ends', 'exited', true, {
    deferUnloads: true,
    rejectOtherWriters: true
  })
  const open = (sessionId: string) =>
    pool.open(launch(), chat().handlers, { sessionId, skillRoots: [] })
  const original = await open('a')
  const neighbor = await open('b')
  const closedBefore = await open('c')
  const closedAfter = await open('d')
  const threadId = await startThread(original)
  const closedBeforeId = await startThread(closedBefore)
  const closedAfterId = await startThread(closedAfter)
  await startThread(neighbor)
  const stuck = servers[0]!
  await original.close()
  await closedBefore.close()
  // Codex reports a thread closed although its writer stays.
  stuck.handlers.onNotification?.('thread/closed', { threadId })
  stuck.handlers.onNotification?.('thread/closed', { threadId: closedBeforeId })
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
  await closedAfter.close()
  stuck.handlers.onNotification?.('thread/closed', { threadId: closedAfterId })

  const fresh = await open('a')
  expect(servers).toHaveLength(2)
  for (const resumeThreadId of [threadId, closedBeforeId, closedAfterId]) {
    await expect(openCodexThread(fresh, { ...resume, resumeThreadId }, null)).rejects.toMatchObject(
      { reason: 'conversationHeldByOrcaServer' }
    )
  }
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
