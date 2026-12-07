import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { structuredSessionWorkerAsleep } from './structured-worker-rest'

const HANDLE = 'structworker_0123456789abcdef'
const IDENTITY = { handle: HANDLE, sessionId: 'session-asleep' }
const RESTED = {
  currentFence: 8,
  restedAt: { at: 1, ownerFence: 7, releasedFence: 8 },
  ownerObservation: { claimStatus: 'released', deathEvidence: { ownerFence: 7 } }
}

const authority = vi.hoisted((): { identity: unknown; hold: unknown; holds: unknown[] } => ({
  identity: null,
  hold: null,
  holds: []
}))
vi.mock('./structured-worker-authority', () => ({
  resolveStructuredWorkerIdentityForSession: () => authority.identity,
  holdStructuredWorker: (identity: unknown) => {
    authority.holds.push(identity)
    return authority.hold
  }
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a database with only the custody row read the overlay makes.
const db = {
  getWorkerTerminalResourceByHandle: () => ({ terminal_handle: HANDLE })
} as unknown as OrchestrationDb

beforeEach(() => {
  authority.identity = IDENTITY
  authority.hold = { kind: 'held', identity: IDENTITY, running: { record: RESTED } }
  authority.holds = []
})

describe('whether a session a reader proved exited runs an asleep worker', () => {
  it('is asleep when the session runs a structured worker Orca holds at rest', () => {
    expect(structuredSessionWorkerAsleep('session-asleep', db)).toBe(true)
    expect(authority.holds).toEqual([IDENTITY])
  })

  it('is never asleep for a chat that runs no structured worker, and holds nothing for it', () => {
    authority.identity = null
    expect(structuredSessionWorkerAsleep('session-chat', db)).toBe(false)
    expect(authority.holds).toEqual([])
  })

  it('is not asleep when Orca no longer holds the worker or its rest is stale', () => {
    authority.hold = { kind: 'not-held', identity: IDENTITY, running: { record: RESTED } }
    expect(structuredSessionWorkerAsleep('session-asleep', db)).toBe(false)
    authority.hold = {
      kind: 'held',
      identity: IDENTITY,
      running: { record: { ...RESTED, currentFence: 9 } }
    }
    expect(structuredSessionWorkerAsleep('session-asleep', db)).toBe(false)
  })
})
