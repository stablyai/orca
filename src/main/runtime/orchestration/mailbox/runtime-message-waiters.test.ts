import { describe, expect, it } from 'vitest'
import { RuntimeMessageWaiters } from './runtime-message-waiters'

describe('RuntimeMessageWaiters', () => {
  it('keeps tracking a replacement question wait when a stale notification arrives', async () => {
    const waiters = new RuntimeMessageWaiters()
    const options = { questionDispatchId: 'dispatch' }
    const original = waiters.wait('worker', options)
    const selected = [...(waiters.get('worker') ?? [])]
    waiters.cancel('worker')
    await expect(original).resolves.toBe('cancelled')

    const replacement = waiters.wait('worker', options)
    try {
      waiters.resolveNotified(selected)
      expect(waiters.hasQuestionAnswerWait('dispatch')).toBe(true)
    } finally {
      waiters.cancel('worker')
    }

    await expect(replacement).resolves.toBe('cancelled')
    expect(waiters.hasQuestionAnswerWait('dispatch')).toBe(false)
  })
})
