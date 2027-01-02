import { expect, it } from 'vitest'
import { RelayOuterError } from '#shared/remote-runtime/relay/client/relay-e2ee-link'
import { RelayDirectorResolveTimeoutError } from '#shared/remote-runtime/relay/client/relay-director-resolve'
import { translate } from '../../i18n/mobile-i18n'
import { classifyConnection } from '../connection/connection-health'
import { RelayHostReachabilityLatch } from './relay-host-reachability-latch'
import { ReplacementAuthenticationTimeoutError } from './replacement-session-authentication'

const attachTimeout = new RelayOuterError(4404, false, 'attach-timeout')
const offline = new RelayOuterError(4404)

function labelAfter(latch: RelayHostReachabilityLatch, ...failures: Error[]): string {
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

it('latches unreachable after two opening or director timeouts while handshaking timeouts stay connecting', () => {
  const openingTimeout = new ReplacementAuthenticationTimeoutError('opening', 12_000)
  const openingLatch = new RelayHostReachabilityLatch()
  expect(labelAfter(openingLatch, openingTimeout)).toBe('Reconnecting…')
  expect(labelAfter(openingLatch, openingTimeout)).toBe("Can't reach Relay")

  const directorTimeout = new RelayDirectorResolveTimeoutError(5_000)
  const directorLatch = new RelayHostReachabilityLatch()
  expect(labelAfter(directorLatch, directorTimeout)).toBe('Reconnecting…')
  expect(labelAfter(directorLatch, directorTimeout)).toBe("Can't reach Relay")

  const handshakeTimeout = new ReplacementAuthenticationTimeoutError('handshaking', 12_000)
  const handshakeLatch = new RelayHostReachabilityLatch()
  handshakeLatch.record(handshakeTimeout)
  handshakeLatch.record(handshakeTimeout)
  expect(handshakeLatch.current()).toBe('connecting')
})
