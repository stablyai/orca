import { describe, expect, it } from 'vitest'
import {
  mobileStructuredSwitchReadChange,
  type MobileStructuredSwitchRead
} from './mobile-structured-agent-switch-reads'

// A card wrongly read as deleted drops the phone's own queued switch, and its landing then retires
// a later pick; a send wrongly read as unfinished keeps a target that claims someone else's switch.
const before: MobileStructuredSwitchRead = {
  queued: [{ messageId: 'card-1' }, { messageId: 'card-2' }],
  submissions: [{ clientMessageId: 'old', dispatchState: 'accepted' }]
}

describe('mobileStructuredSwitchReadChange', () => {
  it('reads a card as deleted only when one live read shows it left untaken', () => {
    const drained: MobileStructuredSwitchRead = {
      queued: [],
      submissions: [
        ...before.submissions,
        { clientMessageId: 'host-fresh', queuedMessageId: 'card-1', dispatchState: 'pending' }
      ]
    }
    expect(mobileStructuredSwitchReadChange(before, drained).deleted).toEqual(new Set(['card-2']))
    // A replaced page that lost earlier submissions may have lost the hand-off too.
    const replaced = { ...drained, submissions: drained.submissions.slice(1) }
    expect(mobileStructuredSwitchReadChange(before, replaced).deleted.size).toBe(0)
    // A queue cut to fit a frame, a split batch and a batch hand-off hide where cards went.
    const cut = { ...drained, queued: [{ messageId: 'other', batchBlock: 'incomplete' as const }] }
    expect(mobileStructuredSwitchReadChange(before, cut).deleted.size).toBe(0)
    const split = { ...drained, queued: [{ messageId: 'op:split:1' }] }
    expect(mobileStructuredSwitchReadChange(before, split).deleted.size).toBe(0)
    const batch = {
      queued: [],
      submissions: [
        ...before.submissions,
        {
          clientMessageId: 'op',
          queuedMessageId: 'queue-batch:op',
          dispatchState: 'pending' as const
        }
      ]
    }
    expect(mobileStructuredSwitchReadChange(before, batch).deleted.size).toBe(0)
    expect(mobileStructuredSwitchReadChange(null, drained).deleted.size).toBe(0)
  })

  it('reads a send as finished once accepted or rejected, unless its card may still be queued', () => {
    const read: MobileStructuredSwitchRead = {
      queued: [{ messageId: 'returned' }],
      submissions: [
        { clientMessageId: 'direct', dispatchState: 'rejected' },
        { clientMessageId: 'fresh', queuedMessageId: 'drained', dispatchState: 'accepted' },
        { clientMessageId: 'fresh-2', queuedMessageId: 'returned', dispatchState: 'rejected' },
        { clientMessageId: 'waiting', dispatchState: 'pending' }
      ]
    }
    const change = mobileStructuredSwitchReadChange(null, read)
    expect(change.accepted).toEqual(new Set(['fresh', 'drained']))
    expect(change.rejected).toEqual(new Set(['direct', 'fresh-2']))
    expect(change.overtaken.size).toBe(0)
    const later = {
      ...read,
      submissions: [
        ...read.submissions,
        { clientMessageId: 'next', dispatchState: 'accepted' as const }
      ]
    }
    expect(mobileStructuredSwitchReadChange(null, later).overtaken).toEqual(
      new Set(['fresh', 'drained'])
    )
    // On opening, the ids the loaded journal names: a delivered send missing from it was overtaken.
    expect(mobileStructuredSwitchReadChange(null, later).listed).toEqual(
      new Set(['direct', 'fresh', 'drained', 'fresh-2', 'returned', 'waiting', 'next'])
    )
    expect(mobileStructuredSwitchReadChange(read, later).listed).toBeNull()
    // A watched chat waits for the status feed instead.
    expect(mobileStructuredSwitchReadChange(read, later).overtaken.size).toBe(0)
    // A cut queue may hide a returned card, so nothing reads as finished.
    const cut = { ...read, queued: [{ messageId: 'other', batchBlock: 'incomplete' as const }] }
    const hidden = mobileStructuredSwitchReadChange(null, cut)
    expect(hidden.accepted.size + hidden.rejected.size).toBe(0)
  })
})
