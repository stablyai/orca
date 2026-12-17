import { describe, expect, it, vi } from 'vitest'
import { ConnectorAckReactions } from './connector-ack-reactions'

describe('ConnectorAckReactions', () => {
  it('waits for an in-flight add before clearing once, drops failed adds, and bounds pending size', async () => {
    const removed: { accountId: string; messageId: string; token: string }[] = []
    const tracker = new ConnectorAckReactions<string>(
      async (accountId, messageId, token) => {
        removed.push({ accountId, messageId, token })
      },
      '[test-ack]',
      2
    )

    // In-flight add resolves after clear is already called; second clear is a no-op.
    const inflight = Promise.withResolvers<string>()
    tracker.track('acct-1', 'msg-1', inflight.promise)
    const clear1 = tracker.clear('acct-1', ['msg-1'])
    const clear2 = tracker.clear('acct-1', ['msg-1'])
    inflight.resolve('rx-1')
    await Promise.all([clear1, clear2])
    expect(removed).toEqual([{ accountId: 'acct-1', messageId: 'msg-1', token: 'rx-1' }])

    // Failed add auto-drops itself and never invokes remove.
    tracker.track('acct-1', 'msg-fail', Promise.reject(new Error('no permission')))
    await tracker.clear('acct-1', ['msg-fail'])
    expect(removed).toHaveLength(1)

    // Bounded capacity evicts the oldest entry first.
    tracker.track('acct-1', 'm1', Promise.resolve('r1'))
    tracker.track('acct-1', 'm2', Promise.resolve('r2'))
    tracker.track('acct-1', 'm3', Promise.resolve('r3'))
    await tracker.clear('acct-1', ['m1', 'm2', 'm3'])
    expect(removed.map((r) => r.messageId)).toEqual(['msg-1', 'm2', 'm3'])
  })

  it('swallows and logs remove failures once without retrying', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    let calls = 0
    const tracker = new ConnectorAckReactions<string>(async () => {
      calls += 1
      throw new Error('already removed')
    }, '[test-ack]')

    tracker.track('acct-1', 'msg-1', Promise.resolve('rx-1'))
    await tracker.clear('acct-1', ['msg-1'])
    await tracker.clear('acct-1', ['msg-1'])

    expect(calls).toBe(1)
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })
})
