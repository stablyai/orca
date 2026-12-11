import { describe, expect, it } from 'vitest'
import { copyJournalWorkAuthority, type JournalWorkAuthority } from './journal-observer-read'

// The held part of a standing reopen floor is what keeps closed cards waiting for the person, so
// a copied authority must carry it.
const authority: JournalWorkAuthority = {
  handle: 'h',
  record: null,
  handingOver: [],
  continuingUnadmitted: [],
  finalizing: [],
  openedThrough: { epoch: 'e', sequence: 4 },
  reopenFloor: { epoch: 'e', sequence: 20, held: 8 },
  operationalRevision: 1,
  stopRevision: 0,
  stop: null
}

describe('copyJournalWorkAuthority', () => {
  it('keeps the held part of the reopen floor', () => {
    expect(copyJournalWorkAuthority(authority).reopenFloor).toEqual({
      epoch: 'e',
      sequence: 20,
      held: 8
    })
  })
})
