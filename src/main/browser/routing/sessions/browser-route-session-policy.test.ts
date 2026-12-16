import { describe, expect, it, vi } from 'vitest'
import {
  prepareBrowserRouteSessionPolicy,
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

it('revokes a stalled admission before retry even when disconnect also stalls', async () => {
  vi.useFakeTimers()
  try {
    const late = Promise.withResolvers<void>()
    const routed = session()
    let stalled = true
    routed.setProxy = () => (stalled ? late.promise : Promise.resolve())
    routed.closeAllConnections = () => (stalled ? late.promise : Promise.resolve())
    let owner = ''
    const prepareOwner = (browserProfileId: string) =>
      prepareBrowserRouteSessionPolicy({
        partition: 'persist:stalled',
        browserProfileId,
        proxyEndpoint: { host: '127.0.0.1', port: 4100 },
        dependencies: {
          getSession: () => routed,
          setupPolicies: (input) => {
            owner = input.browserProfileId
          },
          clearPolicies: () => {
            owner = ''
          }
        }
      })
    const first = expect(prepareOwner('old')).rejects.toThrow('browser_session_proxy_timeout')
    await vi.runAllTimersAsync()
    await first
    stalled = false
    await prepareOwner('new')
    late.resolve()
    await vi.runAllTimersAsync()
    expect(owner).toBe('new')
  } finally {
    vi.useRealTimers()
  }
})
