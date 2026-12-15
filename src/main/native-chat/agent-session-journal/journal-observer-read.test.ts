import { describe, expect, it } from 'vitest'
import {
  copyJournalWorkAuthority,
  copyJournalCurrentWorkAuthority,
  sameJournalCurrentWorkAuthority,
  type JournalWorkAuthority
} from './journal-observer-read'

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

  it('keeps the provider context boundary in current-work snapshots', () => {
    const withBoundary: JournalWorkAuthority = {
      ...authority,
      record: {
        currentFence: 6,
        ownerObservation: {
          claimStatus: 'live',
          unreconciled: false,
          handoffStage: null
        },
        providerContextBoundary: { operationId: 'switch-1', afterFence: 5 }
      }
    }
    const copied = copyJournalCurrentWorkAuthority(withBoundary)
    expect(copied.record?.providerContextBoundary).toEqual({
      operationId: 'switch-1',
      afterFence: 5
    })
    expect(
      sameJournalCurrentWorkAuthority(withBoundary, {
        ...withBoundary,
        record: {
          ...withBoundary.record!,
          providerContextBoundary: { operationId: 'switch-1', afterFence: 6 }
        }
      })
    ).toBe(false)
  })
})
