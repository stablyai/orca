import { describe, expect, it } from 'vitest'
import { requireBindAddress } from './bind-address'

type Interfaces = NonNullable<Parameters<typeof requireBindAddress>[1]>

const on = (name: string, address: string): Interfaces => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only `address` is read
  return { [name]: [{ address }] } as unknown as Interfaces
}

describe('requireBindAddress', () => {
  it('accepts loopback and an assigned Tailscale address', () => {
    expect(() => requireBindAddress('127.0.0.1', {})).not.toThrow()
    expect(() => requireBindAddress('::1', {})).not.toThrow()
    expect(() => requireBindAddress('100.101.1.2', on('utun4', '100.101.1.2'))).not.toThrow()
    expect(() =>
      requireBindAddress('fd7a:115c:a1e0::1', on('tailscale0', 'fd7a:115c:a1e0::1'))
    ).not.toThrow()
  })

  it('refuses wildcard, LAN, hostname and non-Tailscale carrier NAT addresses', () => {
    const lan = on('en0', '192.168.1.20')
    for (const host of ['0.0.0.0', '::', '192.168.1.20', '10.0.0.5', 'localhost', '']) {
      expect(() => requireBindAddress(host, lan), host).toThrow()
    }
    expect(() => requireBindAddress('100.101.1.2', on('en0', '100.101.1.2'))).toThrow()
    expect(() => requireBindAddress('100.101.1.2', {})).toThrow()
  })
})
