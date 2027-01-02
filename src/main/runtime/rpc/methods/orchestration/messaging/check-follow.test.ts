import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeMessageWaiters } from '../../../../orchestration/mailbox/runtime-message-waiters'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { ORCHESTRATION_CHECK_FOLLOW_METHODS } from './check-follow'

const method = ORCHESTRATION_CHECK_FOLLOW_METHODS[0]

describe('orchestration.checkFollow persistent waiter', () => {
  const harness = createOrchestrationRpcHarness()
  afterEach(() => harness.cleanup())

  it('stays registered across wakes, releases on cancel, and keeps unrelated waiters', async () => {
    const waiters = new RuntimeMessageWaiters()
    let wakes = 0
    const held = waiters.hold('term-1', { typeFilter: ['status'] })
    held.onWake(() => (wakes += 1))
    const sibling = waiters.wait('term-1', { typeFilter: ['handoff'], timeoutMs: 2_000 })
    waiters.notifyRouted('term-1', ['status'])
    await vi.waitFor(() => expect(wakes).toBe(1))
    expect(waiters.has('term-1')).toBe(true)
    waiters.notify('term-1')
    expect(wakes).toBe(2)
    waiters.cancel('term-1')
    expect(held.cancelled && (await held.waitForCancel()) === 'cancelled').toBe(true)
    expect(await sibling).not.toBe('timed_out')
    expect(waiters.has('term-1')).toBe(false)
  })

  it('refuses peek and redelivers unread mail on disconnect without waking unrelated types', async () => {
    const { db, runtime, ctx } = harness.setup(false)
    const deliver = vi.spyOn(runtime.parts.mail, 'deliverPendingMessagesForHandle')
    db.messages.insertMessage({
      from: 'term_sender',
      to: 'term_coord',
      type: 'status',
      subject: 's1',
      body: 'b1'
    })
    await expect(
      method.handler({ terminal: 'term_coord', peek: true }, ctx, vi.fn())
    ).rejects.toThrow('--follow only works with consuming reads')
    const ac = new AbortController()
    const emitted: unknown[] = []
    let siblingWoke = false
    void runtime.parts.input.messageWaiters
      .wait('term_coord', { typeFilter: ['handoff'], timeoutMs: 5_000 })
      .then(() => {
        siblingWoke = true
      })
    await method.handler(
      { terminal: 'term_coord', types: 'status' },
      { ...ctx, signal: ac.signal },
      (frame) => {
        emitted.push(frame)
        if (typeof frame === 'object' && frame !== null && 'ready' in frame && frame.ready) {
          ac.abort()
        }
      }
    )
    await Promise.resolve()
    expect(emitted).toEqual([{ ready: true, mailbox: 'term_coord' }])
    expect(deliver).toHaveBeenCalledWith('term_coord')
    expect(siblingWoke).toBe(false)
    runtime.parts.input.messageWaiters.cancel('term_coord')
  })
})
