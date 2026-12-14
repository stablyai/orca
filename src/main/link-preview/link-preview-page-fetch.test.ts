import http from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import {
  fetchLinkPreviewResource,
  type LinkPreviewResourceRequest
} from './link-preview-page-fetch'

const PAGE = '<html><head><title>Post</title></head><body>'

function proxiedRequest(proxyFetch: LinkPreviewResourceRequest['proxyFetch']) {
  return {
    kind: 'page' as const,
    mimeTypes: new Set(['text/html']),
    maxBytes: 1024,
    signal: new AbortController().signal,
    route: async () => 'proxy' as const,
    proxyFetch,
    lookup: () => {
      throw new Error('a proxied hop must not connect from here')
    }
  }
}

describe('fetchLinkPreviewResource through a proxy', () => {
  it('reads the page through the app client without following redirects itself', async () => {
    const proxyFetch = vi.fn(
      async () => new Response(PAGE, { headers: { 'content-type': 'text/html' } })
    )
    const resource = await fetchLinkPreviewResource(
      'https://example.com/post',
      proxiedRequest(proxyFetch)
    )
    expect(resource?.body.toString()).toContain('<title>Post</title>')
    expect(proxyFetch).toHaveBeenCalledWith(
      'https://example.com/post',
      expect.objectContaining({ redirect: 'manual' })
    )
  })

  it('checks each redirect hop again and refuses an internal one', async () => {
    const proxyFetch = vi.fn(
      async () =>
        new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/admin' } })
    )
    const resource = await fetchLinkPreviewResource(
      'https://example.com/post',
      proxiedRequest(proxyFetch)
    )
    expect(resource).toBeNull()
    expect(proxyFetch).toHaveBeenCalledTimes(1)
  })

  it('sends nothing when no route keeps the proxy', async () => {
    const proxyFetch = vi.fn()
    const resource = await fetchLinkPreviewResource('https://example.com/post', {
      ...proxiedRequest(proxyFetch),
      route: async () => 'none'
    })
    expect(resource).toBeNull()
    expect(proxyFetch).not.toHaveBeenCalled()
  })
})

describe('fetchLinkPreviewResource on a direct route', () => {
  it('connects from here and stops reading at </head>', async () => {
    const server = http.createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.write(PAGE)
      // The rest never needs to arrive.
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    const proxyFetch = vi.fn()
    try {
      const resource = await fetchLinkPreviewResource(`http://example.com:${port}/post`, {
        ...proxiedRequest(proxyFetch),
        route: async () => 'direct',
        // Stands in for a public answer, so the test needs no network.
        lookup: (_hostname, options, callback) =>
          options.all
            ? callback(null, [{ address: '127.0.0.1', family: 4 }])
            : callback(null, '127.0.0.1', 4)
      })
      expect(resource?.mimeType).toBe('text/html')
      expect(resource?.body.toString()).toContain('</head>')
      expect(proxyFetch).not.toHaveBeenCalled()
    } finally {
      server.closeAllConnections()
      server.close()
    }
  })
})
