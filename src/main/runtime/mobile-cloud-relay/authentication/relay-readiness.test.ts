import { describe, expect, it } from 'vitest'
import { relayUnavailableReasonFor } from './relay-readiness'

describe('relayUnavailableReasonFor', () => {
  it('classifies Node and Chromium network failures the same way', () => {
    const nodeFailure = (code: string): Error =>
      new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) })
    expect(relayUnavailableReasonFor(nodeFailure('SELF_SIGNED_CERT_IN_CHAIN'))).toBe(
      'tls_untrusted'
    )
    expect(relayUnavailableReasonFor(nodeFailure('UND_ERR_CONNECT_TIMEOUT'))).toBe(
      'connect_timeout'
    )
    expect(relayUnavailableReasonFor(new Error('net::ERR_CERT_AUTHORITY_INVALID'))).toBe(
      'tls_untrusted'
    )
    expect(relayUnavailableReasonFor(new Error('net::ERR_CONNECTION_TIMED_OUT'))).toBe(
      'connect_timeout'
    )
    expect(relayUnavailableReasonFor(new Error('net::ERR_BLOCKED_BY_CLIENT'))).toBe(
      'proxy_policy_unavailable'
    )
    expect(relayUnavailableReasonFor(new Error('net::ERR_PROXY_CONNECTION_FAILED'))).toBe('network')
  })
})
