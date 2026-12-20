import { describe, expect, it } from 'vitest'
import {
  cacheGeneratedRuntimePairingLink,
  clearGeneratedRuntimePairingLink,
  followedRuntimePairingInterface,
  resolveAnotherDeviceAddress,
  resolveBrowserLinkUnavailableGuidance,
  resolveVisibleBrowserLink,
  runtimePairingLinkCache
} from './runtime-pairing-link-state'

const ETHERNET = { name: 'en0', address: '192.168.4.191' }
const THUNDERBOLT = { name: 'bridge0', address: '10.99.88.1' }
const TAILSCALE = { name: 'utun4', address: '100.64.0.5' }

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

  it('withholds a cached plain-HTTP LAN link as soon as HTTPS-only turns on', () => {
    const cached = 'http://192.168.4.191:6768/web-index.html#pairing=synthetic'
    expect(
      resolveVisibleBrowserLink({
        webClientUrl: cached,
        browserLinkUnavailableReason: null,
        httpsOnly: true
      })
    ).toEqual({ webClientUrl: null, browserLinkUnavailableReason: 'https_only_required' })
    expect(
      resolveVisibleBrowserLink({
        webClientUrl: cached,
        browserLinkUnavailableReason: null,
        httpsOnly: false
      })
    ).toEqual({ webClientUrl: cached, browserLinkUnavailableReason: null })
  })

  it('withholds an in-flight HTTP result that resolves after the toggle flips on', () => {
    const lateArriving = 'http://100.64.0.5:6768/web-index.html#pairing=synthetic'
    // Minted while the toggle was off, rendered after it flipped on.
    expect(
      resolveVisibleBrowserLink({
        webClientUrl: lateArriving,
        browserLinkUnavailableReason: null,
        httpsOnly: true
      })
    ).toEqual({ webClientUrl: null, browserLinkUnavailableReason: 'https_only_required' })
  })

  it('keeps HTTPS and literal-loopback HTTP links visible when HTTPS-only is on', () => {
    const secure = 'https://orca.example.com/web-index.html#pairing=synthetic'
    const loopback = 'http://127.0.0.1:6768/web-index.html#pairing=synthetic'
    expect(
      resolveVisibleBrowserLink({
        webClientUrl: secure,
        browserLinkUnavailableReason: null,
        httpsOnly: true
      })
    ).toEqual({ webClientUrl: secure, browserLinkUnavailableReason: null })
    expect(
      resolveVisibleBrowserLink({
        webClientUrl: loopback,
        browserLinkUnavailableReason: null,
        httpsOnly: true
      })
    ).toEqual({ webClientUrl: loopback, browserLinkUnavailableReason: null })
  })

  it('preserves a mint-withheld reason and never invents a link', () => {
    expect(
      resolveVisibleBrowserLink({
        webClientUrl: null,
        browserLinkUnavailableReason: 'https_only_required',
        httpsOnly: false
      })
    ).toEqual({ webClientUrl: null, browserLinkUnavailableReason: 'https_only_required' })
    expect(
      resolveVisibleBrowserLink({
        webClientUrl: null,
        browserLinkUnavailableReason: null,
        httpsOnly: true
      })
    ).toEqual({ webClientUrl: null, browserLinkUnavailableReason: null })
  })

  it('tells the user to create a new link when a withheld offer outlives HTTPS-only', () => {
    expect(
      resolveBrowserLinkUnavailableGuidance({
        browserLinkUnavailableReason: 'https_only_required',
        httpsOnly: false
      })
    ).toBe('https_only_disabled')
    expect(
      resolveBrowserLinkUnavailableGuidance({
        browserLinkUnavailableReason: 'https_only_required',
        httpsOnly: true
      })
    ).toBe('https_only_required')
    expect(
      resolveBrowserLinkUnavailableGuidance({
        browserLinkUnavailableReason: null,
        httpsOnly: false
      })
    ).toBe('unavailable')
    expect(
      resolveBrowserLinkUnavailableGuidance({
        browserLinkUnavailableReason: null,
        httpsOnly: true
      })
    ).toBe('unavailable')
  })

  it('uses the top-ranked address when nothing was chosen or listed', () => {
    expect(resolveAnotherDeviceAddress([TAILSCALE, ETHERNET], '', null)).toBe('100.64.0.5')
    expect(resolveAnotherDeviceAddress([], '', THUNDERBOLT)).toBe('')
  })

  it('caches and clears the browser-link HTTPS-only reason with the generated link', () => {
    cacheGeneratedRuntimePairingLink({
      address: '192.168.4.191',
      pairingUrl: 'orca://pair?code=test',
      webClientUrl: null,
      browserLinkUnavailableReason: 'https_only_required',
      deviceId: 'device-1',
      expiresAt: null
    })
    expect(runtimePairingLinkCache.browserLinkUnavailableReason).toBe('https_only_required')

    clearGeneratedRuntimePairingLink()
    expect(runtimePairingLinkCache.browserLinkUnavailableReason).toBeNull()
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
