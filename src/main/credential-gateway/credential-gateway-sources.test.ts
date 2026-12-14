import { describe, expect, it } from 'vitest'
import { parseGatewayAllowedSources } from './credential-gateway-sources'

describe('parseGatewayAllowedSources', () => {
  it('admits only loopback and the listed ranges once set', () => {
    const allowed = parseGatewayAllowedSources(' 192.0.2.0/28, 198.51.100.7 ,2001:db8:1::/48')
    if (!allowed) {
      throw new Error('expected a guard')
    }
    expect(
      [
        '192.0.2.1',
        '192.0.2.15',
        '::ffff:192.0.2.3',
        '198.51.100.7',
        '2001:db8:1::5',
        '127.0.0.1',
        '::1'
      ].every(allowed)
    ).toBe(true)
    expect(
      ['192.0.2.16', '198.51.100.8', '2001:db8:2::5', '203.0.113.1', '', 'node-a'].some(allowed)
    ).toBe(false)
  })

  it('is off when unset and refuses a list it cannot read in full', () => {
    expect(parseGatewayAllowedSources(undefined)).toBeUndefined()
    expect(parseGatewayAllowedSources(' , ')).toBeUndefined()
    for (const bad of ['192.0.2.0/33', '0.0.0.0/0', '192.0.2.0/24/1', 'node-a', '192.0.2.0/x']) {
      expect(parseGatewayAllowedSources(`198.51.100.7,${bad}`)).toBeNull()
    }
  })
})
