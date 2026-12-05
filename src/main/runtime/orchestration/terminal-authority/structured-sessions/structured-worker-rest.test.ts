import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { RunningStructuredSession } from '../../addressing/session-lineage/structured-session-lineage'
import { structuredWorkerAsleep } from './structured-worker-rest'

const custody = vi.hoisted((): { addressable: boolean | null } => ({ addressable: true }))
vi.mock('./structured-worker-custody', () => ({
  structuredWorkerAddressable: () => custody.addressable
}))

const HANDLE = 'structworker_0123456789abcdef'

function running(view: { currentFence: number; ownerFence: number | null; rested: boolean }) {
  const session = {
    sessionId: 'session-asleep',
    lineage: ['session-asleep'],
    record: {
      currentFence: view.currentFence,
      ...(view.rested ? { restedAt: { at: 1, ownerFence: 7, releasedFence: 8 } } : {}),
      ownerObservation: {
        claimStatus: 'released',
        deathEvidence: view.ownerFence === null ? null : { ownerFence: view.ownerFence }
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a session view with only the rest facts and identity the overlay reads.
  return session as unknown as RunningStructuredSession
}

function database(row: unknown) {
  const reads: string[] = []
  const fake = {
    getWorkerTerminalResourceByHandle: (handle: string) => {
      reads.push(handle)
      return row
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a database with only the custody row read the overlay makes.
  return { db: fake as unknown as OrchestrationDb, reads }
}

const ROW = { terminal_handle: HANDLE, ownership_state: 'owned', release_state: 'active' }
const ASLEEP = { currentFence: 8, ownerFence: 7, rested: true }

beforeEach(() => {
  custody.addressable = true
})

describe('whether a structured worker is asleep', () => {
  it('is asleep when its process is gone, its rest is current and its custody row holds it', () => {
    const { db, reads } = database(ROW)
    expect(structuredWorkerAsleep('exited', running(ASLEEP), HANDLE, db)).toBe(true)
    expect(reads).toEqual([HANDLE])
  })

  it('reads no custody row unless the process is proven gone and the rest is current', () => {
    const { db, reads } = database(ROW)
    expect(structuredWorkerAsleep('live', running(ASLEEP), HANDLE, db)).toBe(false)
    expect(structuredWorkerAsleep('unverifiable', running(ASLEEP), HANDLE, db)).toBe(false)
    expect(
      structuredWorkerAsleep('exited', running({ ...ASLEEP, rested: false }), HANDLE, db)
    ).toBe(false)
    expect(
      structuredWorkerAsleep('exited', running({ ...ASLEEP, currentFence: 10 }), HANDLE, db)
    ).toBe(false)
    expect(
      structuredWorkerAsleep('exited', running({ ...ASLEEP, ownerFence: 9 }), HANDLE, db)
    ).toBe(false)
    expect(reads).toEqual([])
  })

  it('is not asleep with no database, no custody row, or custody it cannot read or does not hold', () => {
    expect(structuredWorkerAsleep('exited', running(ASLEEP), HANDLE, null)).toBe(false)
    expect(structuredWorkerAsleep('exited', running(ASLEEP), HANDLE, database(undefined).db)).toBe(
      false
    )
    custody.addressable = null
    expect(structuredWorkerAsleep('exited', running(ASLEEP), HANDLE, database(ROW).db)).toBe(false)
    custody.addressable = false
    expect(structuredWorkerAsleep('exited', running(ASLEEP), HANDLE, database(ROW).db)).toBe(false)
  })
})
