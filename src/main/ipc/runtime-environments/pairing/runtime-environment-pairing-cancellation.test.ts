import { afterEach, describe, expect, it } from 'vitest'
import {
  beginPairingVerification,
  cancelPairingVerification
} from './runtime-environment-pairing-cancellation'

const activeRequests: { requestId: string; cancelToken: string }[] = []

function begin(requestId: string, senderId: number, cancelToken = `token-${requestId}`) {
  const pending = beginPairingVerification(requestId, senderId, cancelToken)
  activeRequests.push({ requestId, cancelToken })
  return pending
}

afterEach(() => {
  for (const { requestId, cancelToken } of activeRequests.splice(0)) {
    // Cleanup via an arbitrary sender is safe: mismatched senders return not-found.
    cancelPairingVerification(requestId, -1, cancelToken)
  }
})

describe('pairing verification cancellation registry', () => {
  it('only lets the originating sender with the attempt token cancel an in-flight request', () => {
    const pending = begin('req-1', 11, 'tok-1')

    expect(cancelPairingVerification('req-1', 22, 'tok-1')).toBe('not-found')
    expect(cancelPairingVerification('req-1', 11, 'wrong-token')).toBe('not-found')
    expect(cancelPairingVerification('req-1', 11, undefined)).toBe('not-found')
    expect(pending.signal?.aborted).toBe(false)

    expect(cancelPairingVerification('req-1', 11, 'tok-1')).toBe('cancelled')
    expect(pending.signal?.aborted).toBe(true)
    expect(cancelPairingVerification('req-1', 11, 'tok-1')).toBe('not-found')
  })

  it('rejects a duplicate request id without replacing the original request', () => {
    const original = begin('req-2', 11, 'tok-2')

    expect(() => beginPairingVerification('req-2', 22, 'other-token')).toThrow()
    expect(original.signal?.aborted).toBe(false)
    expect(cancelPairingVerification('req-2', 11, 'tok-2')).toBe('cancelled')
    expect(original.signal?.aborted).toBe(true)
  })

  it('refuses cancellation once the handoff commits, even from the originating sender', () => {
    const pending = begin('req-3', 11, 'tok-3')

    pending.markCommitted()
    expect(cancelPairingVerification('req-3', 11, 'tok-3')).toBe('committed')
    expect(pending.signal?.aborted).toBe(false)

    pending.end()
    expect(cancelPairingVerification('req-3', 11, 'tok-3')).toBe('not-found')
  })

  it('does not let an old attempt cancel a successor that reuses its request id', () => {
    const first = begin('req-4', 11, 'token-old')
    first.end()
    const second = begin('req-4', 11, 'token-new')

    expect(cancelPairingVerification('req-4', 11, 'token-old')).toBe('not-found')
    expect(second.signal?.aborted).toBe(false)
    expect(cancelPairingVerification('req-4', 11, 'token-new')).toBe('cancelled')
    expect(second.signal?.aborted).toBe(true)
  })

  it('only removes the entry owned by the ending request', () => {
    const first = begin('req-5', 11, 'tok-first')
    first.end()
    const second = begin('req-5', 22, 'tok-second')

    first.end()
    expect(cancelPairingVerification('req-5', 22, 'tok-second')).toBe('cancelled')
    expect(second.signal?.aborted).toBe(true)
  })
})
