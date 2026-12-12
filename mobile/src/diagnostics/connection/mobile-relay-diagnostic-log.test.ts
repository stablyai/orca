// STA-19318: a relay session that drops says which kind of origin closed it, with what code and a
// short reason, and nothing that identifies a host, cell, user or credential.
import { describe, expect, it } from 'vitest'
import { RelayOuterError } from '../../../../src/shared/remote-runtime/relay/client/relay-e2ee-link'
import { relayOriginKind } from '../../../../src/shared/remote-runtime/relay/client/relay-origin-kind'
import type { RelayRecoveryLog } from './mobile-relay-recovery-log'
import { logRelayDialFailure, sanitizeRelayCloseReason } from './mobile-relay-diagnostic-log'

function capture(): {
  log: RelayRecoveryLog
  lines: { message: string; detail?: string; evidence?: Parameters<RelayRecoveryLog>[2] }[]
} {
  const lines: { message: string; detail?: string; evidence?: Parameters<RelayRecoveryLog>[2] }[] =
    []
  return { log: (message, detail, evidence) => lines.push({ message, detail, evidence }), lines }
}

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
  it('keeps short server phrases and short numbers', () => {
    expect(sanitizeRelayCloseReason('relay authorization expired')).toBe(
      'relay authorization expired'
    )
    expect(sanitizeRelayCloseReason('host-offline code: 4503')).toBe('host-offline code: 4503')
    expect(sanitizeRelayCloseReason('')).toBe('')
  })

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

  it('caps at 48 characters on a word boundary', () => {
    const capped = sanitizeRelayCloseReason('relay connection rejected '.repeat(5))
    expect(capped.length).toBeLessThanOrEqual(48)
    expect(capped).toBe('relay connection rejected relay connection')
  })
})

describe('active relay session failure line', () => {
  it('carries origin kind, close code and a clean reason', () => {
    const { log, lines } = capture()
    logRelayDialFailure(
      log,
      new RelayOuterError(1001, false, 'going away 9f8e7d6c5b4a3210', 'edge'),
      'active-session'
    )
    expect(lines).toEqual([
      {
        message: 'active relay session failed',
        detail: 'Error: relay_outer_1001; origin=edge close=1001 reason="going away <redacted>"',
        evidence: {
          level: 'error',
          code: 'relay-session-failed',
          relayCloseCode: 1001,
          relayOriginKind: 'edge'
        }
      }
    ])
  })

  it('omits an empty reason and adds nothing to non-socket failures', () => {
    const { log, lines } = capture()
    logRelayDialFailure(log, new RelayOuterError(1006, false, '', 'cell'), 'active-session')
    logRelayDialFailure(log, new Error('relay_dial_timeout'))
    expect(lines.map((line) => line.detail)).toEqual([
      'Error: relay_outer_1006; origin=cell close=1006',
      'Error: relay_dial_timeout'
    ])
  })
})
