import { expect, it } from 'vitest'
import { RelayOuterError } from '../../../../src/shared/remote-runtime/relay/client/relay-e2ee-link'
import { translate } from '../../i18n/mobile-i18n'
import { classifyConnection, isConnectionOutage } from '../connection/connection-health'
import { RelayHostReachabilityLatch } from './relay-host-reachability-latch'

const attachTimeout = new RelayOuterError(4404, false, 'attach-timeout')
const offline = new RelayOuterError(4404)

function labelAfter(latch: RelayHostReachabilityLatch, ...failures: RelayOuterError[]): string {
  failures.forEach((failure) => latch.record(failure))
  return classifyConnection(
    {
      state: 'reconnecting',
      reconnectAttempts: 0,
      lastConnectedAt: null,
      hostName: 'Studio Mac',
      relayHostReachability: latch.current()
    },
    translate
  ).label
}

it('tells a computer that is on but does not answer from one that is off, until it connects', () => {
  const latch = new RelayHostReachabilityLatch()
  expect(labelAfter(latch, attachTimeout)).toBe('Reconnecting…')
  expect(labelAfter(latch, attachTimeout)).toBe("Can't connect")
  latch.clear()
  expect(latch.current()).toBe('connecting')
  expect(labelAfter(latch, attachTimeout)).toBe('Reconnecting…')
})

it('counts both as one outage, named by the newest', () => {
  expect(labelAfter(new RelayHostReachabilityLatch(), offline, attachTimeout)).toBe("Can't connect")
  expect(labelAfter(new RelayHostReachabilityLatch(), attachTimeout, offline)).toBe(
    'Studio Mac is offline'
  )
})

it('offers manual recovery during Relay backoff from the third failure', () => {
  const classify = (state: 'reconnecting' | 'disconnected', reconnectAttempts: number) =>
    classifyConnection(
      { state, reconnectAttempts, lastConnectedAt: null, pendingPath: 'relay' },
      translate
    )

  const early = classify('reconnecting', 2)
  expect(early.kind).toBe('normal')
  expect(isConnectionOutage(early)).toBe(false)
  for (const verdict of [classify('disconnected', 3), classify('reconnecting', 11)]) {
    expect(verdict.kind).toBe('warning')
    expect(isConnectionOutage(verdict)).toBe(true)
  }
  expect(classify('reconnecting', 12).kind).toBe('unreachable')
})
