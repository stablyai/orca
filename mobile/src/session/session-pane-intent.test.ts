import { describe, expect, it } from 'vitest'
import { BRIDGE_MAX_ROUTE_PARAM_CHARS } from '../mobile-web-shell/bridge/protocol/bridge-caps'
import { decodeSubagentRouteId, encodeSubagentRouteId } from './session-pane-intent'

describe('subagent route id codec', () => {
  it('encodes to hardcoded base64url values', () => {
    expect(encodeSubagentRouteId('a/b')).toBe('b64.YS9i')
    expect(encodeSubagentRouteId('ü日本')).toBe('b64.w7zml6XmnKw')
  })

  it('round-trips ids with URI-significant and non-ASCII characters', () => {
    for (const id of ['a%2Fb', 'a/b', 'a+b=c', '-', 'a b', 'ü日本']) {
      const encoded = encodeSubagentRouteId(id)!
      expect(decodeSubagentRouteId(encoded)).toBe(id)
      expect(encoded).not.toContain('%')
      expect(decodeURIComponent(decodeURIComponent(encoded))).toBe(encoded)
    }
  })

  it('returns null past the route param limit and keeps an id that exactly fits', () => {
    const fits = encodeSubagentRouteId('x'.repeat(765))
    expect(fits).toHaveLength(BRIDGE_MAX_ROUTE_PARAM_CHARS)
    expect(encodeSubagentRouteId('x'.repeat(766))).toBeNull()
  })

  it('rejects values that were not encoded by this codec', () => {
    expect(decodeSubagentRouteId('YS9i')).toBeNull()
    expect(decodeSubagentRouteId('b64.YS+i')).toBeNull()
    expect(decodeSubagentRouteId('b64.!!!!')).toBeNull()
    expect(decodeSubagentRouteId('b64._w')).toBeNull()
  })
})
