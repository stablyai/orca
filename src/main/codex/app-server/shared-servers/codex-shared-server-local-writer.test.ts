import { expect, it } from 'vitest'
import { openCodexThread } from '../../structured/threads/codex-structured-thread-open'
import { toCodexAppServerResponseError } from '../codex-app-server-request-error'
import { chat, fakeCodex, launch, startThread } from './codex-shared-server-pool-fixture'

const localWriterError = (threadId: string, code = -32603) =>
  toCodexAppServerResponseError('thread/resume', {
    code,
    message: `error resuming thread: Fatal error: Failed to initialize session: invalid thread-store request: thread ${threadId} already has a live local writer`
  })

it('recovers the same conversation after its local writer releases and leaves a neighboring chat running', async () => {
  const { connect, pool, servers } = fakeCodex('ends', 'exited', true, {
    deferUnloads: true,
    rejectOtherWriters: true
  })
  const original = await pool.open(launch(), chat().handlers, { sessionId: 'a', skillRoots: [] })
  const neighbor = await pool.open(launch(), chat().handlers, { sessionId: 'b', skillRoots: [] })
  const threadId = await startThread(original)
  const neighborThread = await startThread(neighbor)
  const shared = servers[0]!
  await original.close()
  const dedicated = await connect(launch())
  const refused = Promise.withResolvers<void>()
  const resumed = openCodexThread(
    {
      request: async (method, params, options) => {
        try {
          return await dedicated.request(method, params, options)
        } catch {
          refused.resolve()
          throw localWriterError(threadId)
        }
      }
    },
    { cwd: '/work', resumeThreadId: threadId, supersedeIfUnsaved: true },
    null
  ).catch((error: unknown) => error)
  try {
    await refused.promise
    expect(shared.hasWriter(threadId)).toBe(true)
    expect(servers[1]!.hasWriter(threadId)).toBe(false)
    shared.finishUnload(threadId)
    await expect(resumed).resolves.toMatchObject({ threadId })
    expect(shared.hasWriter(threadId)).toBe(false)
    expect(servers[1]!.hasWriter(threadId)).toBe(true)
    expect(neighbor.closed).toBe(false)
    expect(shared.hasWriter(neighborThread)).toBe(true)
  } finally {
    shared.finishUnload(threadId)
    await neighbor.close()
    shared.finishUnload(neighborThread)
    await dedicated.close()
  }
})

it('retains a busy saved conversation as a recoverable ownership refusal', async () => {
  const failure = localWriterError('saved-thread')
  const result = openCodexThread(
    {
      request: async () => {
        throw failure
      }
    },
    { cwd: '/work', resumeThreadId: 'saved-thread', supersedeIfUnsaved: true },
    null
  )
  await expect(result).rejects.toMatchObject({
    name: 'AgentSessionAcquisitionRefusal',
    reason: 'conversationOpenElsewhere',
    cause: failure
  })
})
