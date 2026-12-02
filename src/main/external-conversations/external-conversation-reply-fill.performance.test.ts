import { describe, expect, it, vi } from 'vitest'
import {
  admit,
  asked,
  installReplyMatrix,
  NOW,
  stampOf,
  start
} from './connector-reply-matrix.test-fixture'

installReplyMatrix()

describe('reply fill post-attempt lookups', () => {
  it.each([
    { prose: 'The report.', calls: 0 },
    {
      prose: 'NO_REPLY',
      beforeTeardownProse: 'The report.',
      calls: 1
    }
  ])('checks post history $calls times across one thread’s rows', async (example) => {
    vi.setSystemTime(NOW - 1)
    const p = start({
      bot: true,
      retry: { send: async () => 'refused' }
    })
    const posted = vi.spyOn(p.retry!, 'posted')
    const carried = ['d2', 'd3', 'd4']
    admit(p.db, 'm1', asked('d1', carried))
    await p.fillTurn({
      sessionId: 'chat-1',
      turnItemId: 'item:t1',
      stamps: [{ ...stampOf('d1'), carried }],
      outcome: 'success',
      bot: true,
      links: [],
      turnStartedAt: NOW,
      actionWindow: { start: 1, end: 2 },
      prose: example.prose,
      earlierProse: example.prose,
      ...(example.beforeTeardownProse ? { beforeTeardownProse: example.beforeTeardownProse } : {})
    })
    expect(posted).toHaveBeenCalledTimes(example.calls)
    expect(Object.values(p.outcomes()).map((row) => [row.outcome, row.prose])).toEqual(
      Array.from({ length: 4 }, () => ['answered', 'The report.'])
    )
  })
})
