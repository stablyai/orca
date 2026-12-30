// STA-19318: a relay session that drops says which kind of origin closed it, with what code and a
// short reason, and nothing that identifies a host, cell, user or credential.
import { describe, expect, it } from 'vitest'
import { relayOriginKind } from '../../../../src/shared/remote-runtime/relay/client/relay-origin-kind'
import { sanitizeRelayCloseReason } from './mobile-relay-diagnostic-log'

describe('relay origin kind', () => {
  it('names the origin kind from the first DNS label only, never the URL itself', () => {
    expect(relayOriginKind('https://edge.relay.example')).toBe('edge')
    expect(relayOriginKind('https://c27.relay.example')).toBe('cell')
    expect(relayOriginKind('https://relay-c3.example')).toBe('cell')
    expect(relayOriginKind('https://relay.example', 'https://relay.example/')).toBe('director')
    expect(relayOriginKind('https://cx.relay.example')).toBe('other')
    expect(relayOriginKind('https://edges.relay.example')).toBe('other')
    expect(relayOriginKind('not a url')).toBe('other')
  })
})

describe('relay close reason sanitizing', () => {
  it('redacts every word outside the allowlist, quotes and semicolons included', () => {
    expect(sanitizeRelayCloseReason('moved to wss://cell.example/v1/connect/abc')).toBe(
      'moved to <redacted>'
    )
    expect(sanitizeRelayCloseReason('cell c27.relay.example draining')).toBe(
      'cell <redacted> draining'
    )
    expect(sanitizeRelayCloseReason('host 3f9a1c2b7d gone')).toBe('host <redacted> gone')
    expect(sanitizeRelayCloseReason('Host "x"; gone')).toBe('<redacted> <redacted> gone')
    expect(sanitizeRelayCloseReason('caf\u00e9 closed')).toBe('<redacted> closed')
  })
})
