import { describe, expect, it } from 'vitest'
import { rebaseActivityMarkRecord } from './activity-mark-write-rebase'

describe('rebaseActivityMarkRecord', () => {
  it("keeps this window's own edits per key and takes the host's record for every other key", () => {
    const base = { evicted: 1, deleted: 2, mine: 3, untouched: 4 }
    // This window read `mine` again and added `added`.
    const local = { evicted: 1, deleted: 2, mine: 30, untouched: 4, added: 5 }
    // The host evicted `evicted`, another device deleted `deleted`, added `other` and moved `untouched`.
    const incoming = { mine: 3, untouched: 40, added: 5, other: 6 }
    expect(rebaseActivityMarkRecord(base, local, incoming)).toEqual({
      mine: 30,
      untouched: 40,
      added: 5,
      other: 6
    })
  })

  it('lets a key still in flight keep a flip back to the base value', () => {
    const base = { k: 1 }
    // Read at 2 (sent, in flight), then put back to 1 before the host answered with 2.
    expect(rebaseActivityMarkRecord(base, base, { k: 2 }, ['k'])).toEqual({ k: 1 })
    // An in-flight deletion likewise beats the host's copy from before it.
    expect(rebaseActivityMarkRecord({}, {}, { k: 2 }, ['k'])).toEqual({})
  })

  it('returns the host record itself when nothing of its own differs', () => {
    const incoming = { a: 1 }
    const base = { a: 1, b: 2 }
    expect(rebaseActivityMarkRecord(base, base, incoming)).toBe(incoming)
  })
})
