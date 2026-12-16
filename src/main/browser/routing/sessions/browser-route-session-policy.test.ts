import { describe, expect, it, vi } from 'vitest'
import {
  prepareBrowserRouteSessionPolicy,
  releaseBrowserRouteSessionPolicyOwnership,
  type BrowserRouteElectronSession,
  type BrowserRouteViewer
} from './browser-route-session-policy'

const SOCKS = 'SOCKS5 127.0.0.1:4100'

// Chromium's answers for the two probes under each rule string, as Electron 41 resolves them
// (loopback is proxied unless bypassed; `*` sends the rest direct).
function session(): BrowserRouteElectronSession & { rules: string[] } {
  const rules: string[] = []
  return {
    rules,
    setProxy: async (config) => void rules.push(config.proxyBypassRules),
    closeAllConnections: async () => {},
    resolveProxy: async (url) =>
      new URL(url).hostname === '127.0.0.1' || !rules.at(-1)?.startsWith('*') ? SOCKS : 'DIRECT'
  }
}

async function prepare(viewer: BrowserRouteViewer | undefined) {
  const routed = session()
  await prepareBrowserRouteSessionPolicy({
    partition: 'persist:p',
    browserProfileId: 'default',
    proxyEndpoint: { host: '127.0.0.1', port: 4100 },
    ...(viewer ? { viewer } : {}),
    dependencies: {
      getSession: () => routed,
      setupPolicies: () => {},
      clearPolicies: () => {}
    }
  })
  return routed.rules
}

describe('what a client-hosted page sends through its host', () => {
  it('sends everything through one of your own computers, as before', async () => {
    expect(await prepare(undefined)).toEqual(['<-loopback>'])
    expect(await prepare('own-computer')).toEqual(['<-loopback>'])
  })

  it('sends only loopback through a teammate’s host, the rest direct from this machine', async () => {
    expect(await prepare('teammate')).toEqual(['*,<-loopback>,169.254.0.0/16,fe80::/10'])
  })
})

it('serializes a late native proxy change with retries even after ownership is released', async () => {
  vi.useFakeTimers()
  try {
    const late = Promise.withResolvers<void>()
    const routed = session()
    const applied: number[] = []
    routed.setProxy = async ({ proxyRules }) => {
      const port = Number(new URL(proxyRules).port)
      if (port === 4100) {
        await late.promise
      }
      applied.push(port)
    }
    routed.resolveProxy = async () => `SOCKS5 127.0.0.1:${applied.at(-1)}`
    const preparePort = (port: number) =>
      prepareBrowserRouteSessionPolicy({
        partition: 'persist:stalled',
        browserProfileId: 'default',
        proxyEndpoint: { host: '127.0.0.1', port },
        dependencies: {
          getSession: () => routed,
          setupPolicies: () => {},
          clearPolicies: () => {}
        }
      })
    const first = expect(preparePort(4100)).rejects.toThrow('browser_session_proxy_timeout')
    await vi.runAllTimersAsync()
    await first
    releaseBrowserRouteSessionPolicyOwnership('persist:stalled')
    const expired = expect(preparePort(4150)).rejects.toThrow('browser_session_proxy_timeout')
    await vi.runAllTimersAsync()
    await expired
    const retry = preparePort(4200)
    late.resolve()
    await retry
    expect(applied).toEqual([4100, 4200])
  } finally {
    vi.useRealTimers()
  }
})

it('expires stuck probes and cleanup without losing the restore failure or blocking a retry', async () => {
  vi.useFakeTimers()
  try {
    const routed = session()
    const probe = routed.resolveProxy
    const prepareRoute = (setupPolicies: () => void) =>
      prepareBrowserRouteSessionPolicy({
        partition: 'persist:stuck-probe',
        browserProfileId: 'default',
        proxyEndpoint: { host: '127.0.0.1', port: 4100 },
        dependencies: { getSession: () => routed, setupPolicies, clearPolicies: () => {} }
      })
    routed.resolveProxy = () => new Promise(() => {})
    const expired = expect(prepareRoute(() => {})).rejects.toThrow('browser_session_proxy_timeout')
    await vi.runAllTimersAsync()
    await expired
    routed.resolveProxy = probe
    routed.closeAllConnections = () => new Promise(() => {})
    const rejected = expect(
      prepareRoute(() => {
        throw new Error('browser_session_cookie_restore_incomplete')
      })
    ).rejects.toThrow('browser_session_cookie_restore_incomplete')
    await vi.runAllTimersAsync()
    await rejected
    routed.closeAllConnections = async () => {}
    await expect(prepareRoute(() => {})).resolves.toBe(routed)
  } finally {
    vi.useRealTimers()
  }
})
