import { describe, expect, it } from 'vitest'
import { envProxyRoute, routeForProxyRule } from './link-preview-route'

describe('routeForProxyRule', () => {
  it('connects from here only when DIRECT comes first', () => {
    expect(routeForProxyRule('DIRECT')).toBe('direct')
    expect(routeForProxyRule('DIRECT; PROXY proxy.test:8080')).toBe('direct')
  })

  it('goes through the proxy when one comes before DIRECT', () => {
    expect(routeForProxyRule('PROXY proxy.test:8080')).toBe('proxy')
    expect(routeForProxyRule('PROXY proxy.test:8080; DIRECT')).toBe('proxy')
    expect(routeForProxyRule('SOCKS5 proxy.test:1080')).toBe('proxy')
    expect(routeForProxyRule('QUIC proxy.test:443')).toBe('proxy')
  })

  it('skips the preview when the answer names no route', () => {
    expect(routeForProxyRule('')).toBe('none')
  })
})

describe('envProxyRoute', () => {
  const page = new URL('https://example.com/post')

  it('connects from here when no proxy is set for the scheme', () => {
    expect(envProxyRoute(page, {})).toBe('direct')
    expect(envProxyRoute(page, { HTTP_PROXY: 'http://127.0.0.1:8888' })).toBe('direct')
  })

  it('uses an HTTP proxy set for the scheme', () => {
    expect(envProxyRoute(page, { HTTPS_PROXY: 'http://127.0.0.1:8888' })).toBe('proxy')
    expect(envProxyRoute(page, { ALL_PROXY: 'http://127.0.0.1:8888' })).toBe('proxy')
  })

  it('connects from here for a host NO_PROXY bypasses', () => {
    expect(
      envProxyRoute(page, { HTTPS_PROXY: 'http://127.0.0.1:8888', NO_PROXY: 'example.com' })
    ).toBe('direct')
  })

  it('skips the preview for a proxy Node cannot tunnel', () => {
    expect(envProxyRoute(page, { ALL_PROXY: 'socks5://127.0.0.1:1080' })).toBe('none')
  })
})
