import { describe, expect, it } from 'vitest'
import { parseAddressWithPort } from './local-workspace-port-address'

describe('parseAddressWithPort', () => {
  it('enforces the 1..65535 port range for bracketed IPv6 endpoints as well as IPv4', () => {
    expect(parseAddressWithPort('[::1]:3000')).toEqual({ host: '::1', port: 3000 })
    expect(parseAddressWithPort('[::]:8080 (LISTEN)')).toEqual({ host: '::', port: 8080 })
    expect(parseAddressWithPort('[::1]:0')).toBeNull()
    expect(parseAddressWithPort('[::]:0 (LISTEN)')).toBeNull()
    expect(parseAddressWithPort('[::1]:65536')).toBeNull()
    expect(parseAddressWithPort('127.0.0.1:0')).toBeNull()
    expect(parseAddressWithPort('127.0.0.1:70000')).toBeNull()
  })
})
