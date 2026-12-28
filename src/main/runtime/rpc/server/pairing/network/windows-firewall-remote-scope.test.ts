import { describe, expect, it } from 'vitest'
import { hasSufficientWindowsFirewallRemoteScope } from './windows-firewall-remote-scope'

describe('hasSufficientWindowsFirewallRemoteScope', () => {
  it('accepts COM wildcard (*) and comma-separated remote address lists covering the local subnet', () => {
    expect(hasSufficientWindowsFirewallRemoteScope([{ remoteAddresses: ['*'] }], null, null)).toBe(
      true
    )
    expect(
      hasSufficientWindowsFirewallRemoteScope(
        [{ remoteAddresses: ['10.0.0.0/255.0.0.0,192.168.1.0/255.255.255.0'] }],
        '192.168.1.42',
        24
      )
    ).toBe(true)
    expect(
      hasSufficientWindowsFirewallRemoteScope(
        [{ remoteAddresses: ['192.168.1.42/255.255.255.255'] }],
        '192.168.1.42',
        24
      )
    ).toBe(false)
  })
})
