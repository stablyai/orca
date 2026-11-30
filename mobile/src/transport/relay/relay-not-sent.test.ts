import { describe, expect, it, vi } from 'vitest'
import { isRpcDeliveryUnknown } from '../rpc/rpc-delivery-ambiguity'
import { isRpcNotSent } from '../rpc/rpc-not-sent'
import type { ConnectionState } from '../connection/connection-state'
import { MobileRelayConnectWaiters } from './mobile-relay-connect-waiters'
import { RelayPendingRequests } from './relay-pending-requests'

function trackedRequest(pending: RelayPendingRequests, id: string) {
  let rejected: Error | null = null
  pending.track(id, {
    resolve: () => {},
    reject: (error) => {
      rejected = error
    },
    timer: setTimeout(() => {}, 0),
    written: 'tracked'
  })
  return () => rejected
}

describe('relay pending write state', () => {
  it('T-P15b: a tracked entry never handed to sendFrame is not-sent', () => {
    const pending = new RelayPendingRequests()
    const read = trackedRequest(pending, 'r1')
    const failure = new Error('relay link failed')
    pending.rejectAll(failure)
    expect(isRpcNotSent(read())).toBe(true)
    expect(read()).not.toBe(failure)
    expect(isRpcNotSent(failure)).toBe(false)
  })

  it('T-P15a: a synchronous failure while sendFrame runs is delivery-unknown', () => {
    const pending = new RelayPendingRequests()
    const read = trackedRequest(pending, 'r1')
    pending.markAttempting('r1')
    pending.rejectAll(new Error('relay link failed'))
    expect(isRpcDeliveryUnknown(read())).toBe(true)
    expect(isRpcNotSent(read())).toBe(false)
  })

  it('T-P15c / T-D36a: written is delivery-unknown and only written counts for liveness', () => {
    const pending = new RelayPendingRequests()
    trackedRequest(pending, 'tracked')
    trackedRequest(pending, 'attempting')
    pending.markAttempting('attempting')
    expect(pending.hasWritten()).toBe(false)
    const read = trackedRequest(pending, 'written')
    pending.markWritten('written')
    expect(pending.hasWritten()).toBe(true)
    pending.rejectAll(new Error('relay link failed'))
    expect(isRpcDeliveryUnknown(read())).toBe(true)
  })
})

describe('relay connect waiters', () => {
  function source() {
    let state: ConnectionState = 'connecting'
    const listeners = new Set<(next: ConnectionState) => void>()
    return {
      getState: () => state,
      onStateChange: (listener: (next: ConnectionState) => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      publish: (next: ConnectionState) => {
        state = next
        listeners.forEach((listener) => listener(next))
      }
    }
  }

  it('T-P12: retirement, disconnect and timeout all reject before sendRpc as not-sent', async () => {
    vi.useFakeTimers()
    try {
      const session = source()
      const waiters = new MobileRelayConnectWaiters(session)
      const retired = waiters.wait(1_000).catch((error: unknown) => error)
      waiters.releaseAll()
      expect(isRpcNotSent(await retired)).toBe(true)

      const dropped = waiters.wait(1_000).catch((error: unknown) => error)
      session.publish('disconnected')
      expect(isRpcNotSent(await dropped)).toBe(true)

      const timedOut = waiters.wait(1_000).catch((error: unknown) => error)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(isRpcNotSent(await timedOut)).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})
