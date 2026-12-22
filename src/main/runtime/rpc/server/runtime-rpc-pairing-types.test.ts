import { describe, expect, it } from 'vitest'
import type { OrcaRuntimeService } from '../../orca-runtime'
import {
  createWebClientUrl,
  readPersistedRuntimePairingHttpsOnly,
  resolveRuntimeBrowserLink
} from './runtime-rpc-pairing-types'

const PAIRING_URL = 'orca://pair?code=synthetic'

describe('createWebClientUrl', () => {
  it('converts ws endpoints to http and preserves wss/https as https', () => {
    expect(createWebClientUrl('ws://192.168.1.20:6768', PAIRING_URL)).toMatch(
      /^http:\/\/192\.168\.1\.20:6768\/web-index\.html#pairing=/
    )
    expect(createWebClientUrl('wss://orca.example.com', PAIRING_URL)).toMatch(
      /^https:\/\/orca\.example\.com\/web-index\.html#pairing=/
    )
    expect(createWebClientUrl('https://orca.example.com', PAIRING_URL)).toMatch(
      /^https:\/\/orca\.example\.com\/web-index\.html#pairing=/
    )
    expect(createWebClientUrl('http://127.0.0.1:6768', PAIRING_URL)).toMatch(
      /^http:\/\/127\.0\.0\.1:6768\/web-index\.html#pairing=/
    )
  })

  it('rejects unsupported schemes instead of coercing them to http', () => {
    expect(createWebClientUrl('ftp://127.0.0.1:6768', PAIRING_URL)).toBeNull()
    expect(createWebClientUrl('custom://127.0.0.1:6768/path', PAIRING_URL)).toBeNull()
    expect(createWebClientUrl('gopher://192.168.1.20', PAIRING_URL)).toBeNull()
  })

  it('rejects userinfo, port zero, fragments, and raw controls without throwing', () => {
    expect(createWebClientUrl('ws://user@127.0.0.1:6768', PAIRING_URL)).toBeNull()
    expect(createWebClientUrl('wss://user:pass@orca.example.com', PAIRING_URL)).toBeNull()
    expect(createWebClientUrl('ws://127.0.0.1:0', PAIRING_URL)).toBeNull()
    expect(createWebClientUrl('ws://127.0.0.1:00', PAIRING_URL)).toBeNull()
    expect(createWebClientUrl('ws://127.0.0.1:6768/#fragment', PAIRING_URL)).toBeNull()
    expect(createWebClientUrl('ws://ho\tst:6768', PAIRING_URL)).toBeNull()
    expect(createWebClientUrl('ws://127.0.0.1:6768/\npath', PAIRING_URL)).toBeNull()
    expect(createWebClientUrl(' ws://127.0.0.1:6768', PAIRING_URL)).toBeNull()
  })

  it('rejects lone surrogates in endpoint and pairing URL without throwing', () => {
    expect(() => createWebClientUrl('ws://127.0.0.1:6768/\ud800', PAIRING_URL)).not.toThrow()
    expect(createWebClientUrl('ws://127.0.0.1:6768/\ud800', PAIRING_URL)).toBeNull()
    expect(() => createWebClientUrl('ws://127.0.0.1:6768', 'orca://pair?code=\ud800')).not.toThrow()
    expect(createWebClientUrl('ws://127.0.0.1:6768', 'orca://pair?code=\ud800')).toBeNull()
    expect(createWebClientUrl('ws://127.0.0.1:6768', 'orca://pair?code=\udc00')).toBeNull()
  })

  it('rejects malformed endpoints without throwing', () => {
    expect(createWebClientUrl('not a url', PAIRING_URL)).toBeNull()
    expect(createWebClientUrl('', PAIRING_URL)).toBeNull()
    expect(createWebClientUrl('ws://', PAIRING_URL)).toBeNull()
    expect(createWebClientUrl('http://[::1', PAIRING_URL)).toBeNull()
    expect(createWebClientUrl('://host', PAIRING_URL)).toBeNull()
  })
})

describe('resolveRuntimeBrowserLink', () => {
  const resolve = (endpoint: string, httpsOnly: boolean) =>
    resolveRuntimeBrowserLink({
      endpoint,
      pairingUrl: PAIRING_URL,
      scope: 'runtime',
      httpsOnly,
      webClientRoot: '/web-root'
    })

  it('withholds unsupported or malformed endpoints without throwing or coercing', () => {
    expect(resolve('ftp://127.0.0.1:6768', false)).toEqual({ webClientUrl: null })
    expect(resolve('custom://host', true)).toEqual({ webClientUrl: null })
    expect(resolve('not a url', false)).toEqual({ webClientUrl: null })
    expect(resolve('', true)).toEqual({ webClientUrl: null })
    expect(resolve('ws://user@127.0.0.1:6768', false)).toEqual({ webClientUrl: null })
    expect(resolve('ws://127.0.0.1:0', true)).toEqual({ webClientUrl: null })
    expect(resolve('ws://127.0.0.1:6768/#fragment', false)).toEqual({ webClientUrl: null })
    expect(resolve('ws://127.0.0.1:6768/\ud800', true)).toEqual({ webClientUrl: null })
  })

  it('keeps verified mint behavior for supported endpoints', () => {
    expect(resolve('ws://192.168.1.20:6768', false).webClientUrl).toMatch(
      /^http:\/\/192\.168\.1\.20:6768\/web-index\.html#pairing=/
    )
    expect(resolve('ws://192.168.1.20:6768', true)).toEqual({
      webClientUrl: null,
      browserLinkUnavailableReason: 'https_only_required'
    })
    expect(resolve('ws://127.0.0.1:6768', true).webClientUrl).toMatch(
      /^http:\/\/127\.0\.0\.1:6768\/web-index\.html#pairing=/
    )
    expect(resolve('wss://orca.example.com', true).webClientUrl).toMatch(
      /^https:\/\/orca\.example\.com\/web-index\.html#pairing=/
    )
    expect(resolve('https://orca.example.com', true).webClientUrl).toMatch(
      /^https:\/\/orca\.example\.com\/web-index\.html#pairing=/
    )
  })

  it('returns no browser link outside runtime scope', () => {
    expect(
      resolveRuntimeBrowserLink({
        endpoint: 'wss://orca.example.com',
        pairingUrl: PAIRING_URL,
        scope: 'mobile',
        httpsOnly: false,
        webClientRoot: '/web-root'
      })
    ).toEqual({ webClientUrl: null })
  })
})

describe('readPersistedRuntimePairingHttpsOnly', () => {
  const runtimeWith = (store: () => unknown): Pick<OrcaRuntimeService, 'requireStore'> => ({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial store double; the reader touches only the two settings accessors.
    requireStore: store as OrcaRuntimeService['requireStore']
  })
  const fail = (): never => {
    throw new Error('settings read failed')
  }

  it('fails closed when the store is unavailable or an accessor throws', () => {
    expect(readPersistedRuntimePairingHttpsOnly(runtimeWith(fail))).toBe('unreadable')
    expect(
      readPersistedRuntimePairingHttpsOnly(
        runtimeWith(() => ({ getSettledRuntimePairingHttpsOnly: fail }))
      )
    ).toBe('unreadable')
    expect(readPersistedRuntimePairingHttpsOnly(runtimeWith(() => ({ getSettings: fail })))).toBe(
      'unreadable'
    )
  })

  it('keeps a successful off or absent read off', () => {
    const settled = (value: boolean | undefined) =>
      runtimeWith(() => ({ getSettledRuntimePairingHttpsOnly: () => value }))
    expect(readPersistedRuntimePairingHttpsOnly(settled(false))).toBe(false)
    expect(readPersistedRuntimePairingHttpsOnly(settled(undefined))).toBe(false)
    expect(readPersistedRuntimePairingHttpsOnly(settled(true))).toBe(true)
    const settings = (value: boolean | undefined) =>
      runtimeWith(() => ({ getSettings: () => ({ runtimePairingHttpsOnly: value }) }))
    expect(readPersistedRuntimePairingHttpsOnly(settings(false))).toBe(false)
    expect(readPersistedRuntimePairingHttpsOnly(settings(undefined))).toBe(false)
  })
})
