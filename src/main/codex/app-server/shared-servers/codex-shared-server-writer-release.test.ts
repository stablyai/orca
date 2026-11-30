import { expect, it } from 'vitest'
import { openCodexThread } from '../../structured/threads/codex-structured-thread-open'
import { chat, fakeCodex, launch, startThread } from './codex-shared-server-pool-fixture'

it('supplies release evidence only for the pooled writer that refused the resume', async () => {
  let externalWriter = true
  const { pool } = fakeCodex('ends', 'exited', true, {
    externalWriter: (threadId) => threadId === 'external-thread' && externalWriter
  })
  const writer = await pool.open(launch(), chat().handlers, {
    sessionId: 'writer',
    skillRoots: []
  })
  const reader = await pool.open(launch(), chat().handlers, {
    sessionId: 'reader',
    skillRoots: []
  })
  try {
    expect(await startThread(writer)).toBe('thread-1')
    const resume = (resumeThreadId: string) =>
      openCodexThread(reader, { cwd: '/work', resumeThreadId }, null)
    const pooled = await resume('thread-1').catch((error: unknown) => error)
    const external = await resume('external-thread').catch((error: unknown) => error)
    expect(pooled).toMatchObject({
      reason: 'conversationOpenElsewhere',
      writerReleased: expect.any(Promise)
    })
    expect(external).toMatchObject({ reason: 'conversationOpenElsewhere' })
    expect(external).not.toHaveProperty('writerReleased', expect.any(Promise))
    if (!pooled || !(pooled instanceof Error) || !('writerReleased' in pooled)) {
      throw new Error('Expected an observable pooled writer')
    }
    expect(await Promise.race([pooled.writerReleased, Promise.resolve('held')])).toBe('held')
    expect(await writer.close()).toBe(true)
    expect(await pooled.writerReleased).toBe(true)
    expect(await resume('thread-1')).toMatchObject({ threadId: 'thread-1' })
    externalWriter = false
    expect(await resume('external-thread')).toMatchObject({ threadId: 'external-thread' })
  } finally {
    await Promise.all([writer.close(), reader.close()])
  }
})
