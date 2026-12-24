import { describe, expect, it } from 'vitest'
import {
  followedRuntimePairingInterface,
  resolveAnotherDeviceAddress,
  runtimePairingBrowserScheme
} from './runtime-pairing-link-state'

const ETHERNET = { name: 'en0', address: '192.168.4.191' }
const THUNDERBOLT = { name: 'bridge0', address: '10.99.88.1' }
const TAILSCALE = { name: 'utun4', address: '100.64.0.5' }

describe('runtimePairingBrowserScheme', () => {
  it('allows remote HTTP only when HTTPS is optional, including for an existing link', () => {
    const link = 'http://192.168.4.191:6768/web-index.html#pairing=example'
    expect(runtimePairingBrowserScheme(link, false)).toBe('HTTP')
    expect(runtimePairingBrowserScheme(link, true)).toBeNull()
    expect(runtimePairingBrowserScheme('http://localhost.example.org', true)).toBeNull()
    expect(runtimePairingBrowserScheme('http://0.0.0.0', true)).toBeNull()
  })

  it('accepts HTTPS and loopback HTTP, but no other schemes or malformed URLs', () => {
    expect(runtimePairingBrowserScheme('https://example.org/orca/web-index.html', true)).toBe(
      'HTTPS'
    )
    expect(runtimePairingBrowserScheme('http://127.0.0.2:6768', true)).toBe('HTTP')
    expect(runtimePairingBrowserScheme('http://[::1]:6768', true)).toBe('HTTP')
    expect(runtimePairingBrowserScheme('http://localhost:6768', true)).toBe('HTTP')
    expect(runtimePairingBrowserScheme('ws://localhost:6768', true)).toBeNull()
    expect(runtimePairingBrowserScheme('invalid', true)).toBeNull()
  })
})

describe('resolveAnotherDeviceAddress', () => {
  it('keeps a chosen Thunderbolt Bridge address through restart and dropout', () => {
    // Discovery ranks bridge0 last, so the old fallback picked Ethernet.
    const afterRestart = resolveAnotherDeviceAddress([ETHERNET, THUNDERBOLT], '', THUNDERBOLT)
    expect(afterRestart).toBe('10.99.88.1')

    const duringDropout = resolveAnotherDeviceAddress([ETHERNET], afterRestart, THUNDERBOLT)
    expect(duringDropout).toBe('10.99.88.1')

    expect(resolveAnotherDeviceAddress([ETHERNET, THUNDERBOLT], duringDropout, THUNDERBOLT)).toBe(
      '10.99.88.1'
    )
  })

  it('uses the top-ranked address when nothing was chosen or listed', () => {
    expect(resolveAnotherDeviceAddress([TAILSCALE, ETHERNET], '', null)).toBe('100.64.0.5')
    expect(resolveAnotherDeviceAddress([], '', THUNDERBOLT)).toBe('')
  })

  it('follows the chosen interface to its new address when it returns on a new IPv4', () => {
    const renumberedBridge = { name: 'bridge0', address: '10.99.77.1' }
    const interfaces = [ETHERNET, renumberedBridge]

    const address = resolveAnotherDeviceAddress(interfaces, '', THUNDERBOLT)
    expect(address).toBe('10.99.77.1')
    expect(followedRuntimePairingInterface(interfaces, address, THUNDERBOLT)).toEqual(
      renumberedBridge
    )
  })
})
