import { expect, it } from 'vitest'
import { RelayOuterError } from '../../../../src/shared/remote-runtime/relay/client/relay-e2ee-link'
import { translate } from '../../i18n/mobile-i18n'
import { classifyConnection } from '../connection/connection-health'
import { RelayHostReachabilityLatch } from './relay-host-reachability-latch'
import { relayHostReachabilityForFailure } from './relay-host-reachability-failure'

const attachTimeout = new RelayOuterError(4404, false, 'attach-timeout')
const offline = new RelayOuterError(4404)

function labelAfter(latch: RelayHostReachabilityLatch, ...failures: RelayOuterError[]): string {
  failures.forEach((failure) => latch.record(relayHostReachabilityForFailure(failure)))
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
