import { beforeEach, describe, expect, it, vi } from 'vitest'
import { envProxyRoute, linkPreviewRoute, routeForProxyRule } from './link-preview-route'

const mocks = vi.hoisted(() => ({
  proxySession: vi.fn(),
  readiness: vi.fn(),
  resolveProxy: vi.fn(),
  generation: vi.fn()
}))

vi.mock('../network/http-client', () => ({
  getMainHttpClient: () => ({ proxySession: mocks.proxySession })
}))
vi.mock('../network/system-proxy-lookup-cache', () => ({
  coalescedProxySessionReadiness: mocks.readiness,
  coalescedResolveProxy: mocks.resolveProxy
}))
vi.mock('../network/proxy-settings', () => ({
  proxySessionPolicyGeneration: mocks.generation
}))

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

describe('linkPreviewRoute', () => {
  const page = new URL('https://example.com/post')
  const session = {}

  beforeEach(() => {
    vi.resetAllMocks()
    mocks.proxySession.mockReturnValue(session)
    mocks.readiness.mockReturnValue(true)
    mocks.generation.mockReturnValue('policy-1')
  })

  it('takes the route the current proxy policy gives', async () => {
    mocks.resolveProxy.mockResolvedValue('PROXY proxy.test:8080')
    await expect(linkPreviewRoute(page, new AbortController().signal)).resolves.toBe('proxy')
    mocks.resolveProxy.mockResolvedValue('DIRECT')
    await expect(linkPreviewRoute(page, new AbortController().signal)).resolves.toBe('direct')
  })

  it('skips the preview when a new proxy policy starts applying during the lookup', async () => {
    mocks.resolveProxy.mockImplementation(async () => {
      mocks.generation.mockReturnValue('policy-2')
      return 'DIRECT'
    })
    await expect(linkPreviewRoute(page, new AbortController().signal)).resolves.toBe('none')
  })
})
