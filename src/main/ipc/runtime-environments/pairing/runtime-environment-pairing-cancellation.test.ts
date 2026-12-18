import { afterEach, describe, expect, it } from 'vitest'
import {
  beginPairingVerification,
  cancelPairingVerification
} from './runtime-environment-pairing-cancellation'

const activeRequestIds: string[] = []

function begin(requestId: string, senderId: number) {
  const pending = beginPairingVerification(requestId, senderId)
  activeRequestIds.push(requestId)
  return pending
}

afterEach(() => {
  for (const requestId of activeRequestIds.splice(0)) {
    // Cleanup via an arbitrary sender is safe: already-ended ids return not-found.
    cancelPairingVerification(requestId, -1)
  }
})

describe('pairing verification cancellation registry', () => {
  it('only lets the originating sender cancel an in-flight request', () => {
    const pending = begin('req-1', 11)

    expect(cancelPairingVerification('req-1', 22)).toBe('not-found')
    expect(pending.signal?.aborted).toBe(false)

    expect(cancelPairingVerification('req-1', 11)).toBe('cancelled')
    expect(pending.signal?.aborted).toBe(true)
    expect(cancelPairingVerification('req-1', 11)).toBe('not-found')
  })

  it('rejects a duplicate request id without replacing the original request', () => {
    const original = begin('req-2', 11)

    expect(() => beginPairingVerification('req-2', 22)).toThrow()
    expect(original.signal?.aborted).toBe(false)
    expect(cancelPairingVerification('req-2', 11)).toBe('cancelled')
    expect(original.signal?.aborted).toBe(true)
  })

  it('refuses cancellation once the handoff commits, even from the originating sender', () => {
    const pending = begin('req-3', 11)

    pending.markCommitted()
    expect(cancelPairingVerification('req-3', 11)).toBe('committed')
    expect(pending.signal?.aborted).toBe(false)

    pending.end()
    expect(cancelPairingVerification('req-3', 11)).toBe('not-found')
  })

  it('only removes the entry owned by the ending request', () => {
    const first = begin('req-4', 11)
    first.end()
    const second = begin('req-4', 22)

    first.end()
    expect(cancelPairingVerification('req-4', 22)).toBe('cancelled')
    expect(second.signal?.aborted).toBe(true)
  })
})
