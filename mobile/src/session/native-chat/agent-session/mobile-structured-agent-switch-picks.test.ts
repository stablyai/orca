import { describe, expect, it } from 'vitest'
import { mobileStructuredQueuedHandOffs } from './mobile-structured-agent-switch-picks'

// A drained card is journaled under a fresh clientMessageId; only queuedMessageId names the card.
// Missing it prunes the phone's own queued switch, and its landing then retires a later pick.
describe('mobileStructuredQueuedHandOffs', () => {
  it('names drained cards by queuedMessageId, never by the fresh submission id', () => {
    const handOffs = mobileStructuredQueuedHandOffs([
      { clientMessageId: 'host-fresh-1', queuedMessageId: 'card-1' },
      { clientMessageId: 'direct-send' }
    ])
    expect(handOffs).toEqual(new Set(['card-1']))
  })

  it('proves nothing while a batch hides which cards it took', () => {
    expect(
      mobileStructuredQueuedHandOffs([
        { clientMessageId: 'host-fresh-2', queuedMessageId: 'queue-batch:op-1' }
      ])
    ).toBeNull()
  })
})
