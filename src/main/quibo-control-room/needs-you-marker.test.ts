import { describe, expect, it } from 'vitest'
import { needsYouMarker } from './needs-you-marker'

describe('needsYouMarker', () => {
  const t1 = { id: 't1', status: 'needs-owner', updatedAt: '2026-01-01' }
  const t2 = { id: 't2', status: 'open', updatedAt: '2026-01-01' }
  const a1 = { id: 'a1', ticketId: 't1', decision: 'pending' }

  it('ignores order and decided approvals', () => {
    const decided = { id: 'a0', ticketId: 't2', decision: 'approved' }
    expect(needsYouMarker([t2, t1], [decided, a1])).toBe(needsYouMarker([t1, t2], [a1]))
  })

  it('changes when an item is swapped for another at the same count', () => {
    const before = needsYouMarker([t1, t2], [a1])
    const swapped = [
      { ...t1, status: 'done' },
      { ...t2, status: 'needs-owner' }
    ]
    expect(needsYouMarker(swapped, [a1])).not.toBe(before)
    expect(needsYouMarker([t1, t2], [{ ...a1, ticketId: 't2' }])).not.toBe(before)
    expect(needsYouMarker([t1, t2], [])).not.toBe(before)
  })
})
