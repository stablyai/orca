import diagnosticsChannel from 'node:diagnostics_channel'
import { once } from 'node:events'
import http from 'node:http'
import type { LookupFunction } from 'node:net'
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchLinkPreviewResource, type LinkPreviewResource } from './link-preview-page-fetch'

const HTML = '<html><head><title>Compressed</title></head><body>ok</body></html>'
const loopbackLookup: LookupFunction = (_hostname, options, callback) => {
  if (options.all) {
    callback(null, [{ address: '127.0.0.1', family: 4 }])
    return
  }
  callback(null, '127.0.0.1', 4)
}

let server: http.Server
let answer: http.RequestListener

function fetchDirect(
  kind: 'page' | 'image',
  maxBytes: number,
  signal: AbortSignal = AbortSignal.timeout(5_000)
): Promise<LinkPreviewResource | null> {
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return fetchLinkPreviewResource(`http://preview.example:${port}/`, {
    kind,
    mimeTypes: new Set([kind === 'page' ? 'text/html' : 'image/png']),
    maxBytes,
    signal,
    lookup: loopbackLookup
  })
}

describe('an encoded response to a direct link preview fetch', () => {
  beforeEach(async () => {
    for (const name of ['http_proxy', 'https_proxy', 'all_proxy']) {
      vi.stubEnv(name, undefined)
      vi.stubEnv(name.toUpperCase(), undefined)
    }
    server = http.createServer((req, res) => answer(req, res)).listen(0, '127.0.0.1')
    await once(server, 'listening')
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })

  it.each([
    ['gzip', gzipSync(HTML)],
    ['deflate', deflateSync(HTML)],
    ['br', brotliCompressSync(HTML)],
    // Mislabelled plain pages exist; browsers and the proxied path read them as they are.
    ['utf-8', Buffer.from(HTML)]
  ])('reads a page sent as %s', async (encoding, body) => {
    answer = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': encoding }).end(body)
    }
    expect((await fetchDirect('page', 64 * 1024))?.body.toString()).toBe(HTML)
  })

  it('follows a redirect before looking at its encoding', async () => {
    answer = (req, res) => {
      if (req.url === '/') {
        res.writeHead(302, { location: '/new', 'content-encoding': 'gzip' }).end('not gzip')
        return
      }
      res.writeHead(200, { 'content-type': 'text/html' }).end(HTML)
    }
    expect((await fetchDirect('page', 64 * 1024))?.url.pathname).toBe('/new')
  })

  it('caps an image by its decoded size, not its sent size', async () => {
    const send = (image: Buffer): void => {
      const body = gzipSync(image)
      answer = (_req, res) => {
        res
          .writeHead(200, {
            'content-type': 'image/png',
            'content-encoding': 'gzip',
            'content-length': body.length
          })
          .end(body)
      }
    }
    send(Buffer.alloc(1024 * 1024))
    expect(await fetchDirect('image', 4096)).toBeNull()
    // Gzip makes a tiny image larger than the cap it fits in.
    send(Buffer.from('tiny'))
    expect((await fetchDirect('image', 4))?.body.toString()).toBe('tiny')
  })

  it('stops reading and closes the connection when aborted inside the body', async () => {
    const controller = new AbortController()
    let closed: Promise<unknown> | undefined
    answer = (_req, res) => {
      closed = once(res, 'close')
      res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' })
      res.write(gzipSync(HTML).subarray(0, 20))
    }
    const abortOnceReading = (message: unknown): void => {
      if (
        typeof message === 'object' &&
        message !== null &&
        'request' in message &&
        message.request instanceof http.ClientRequest
      ) {
        message.request.once('response', () => controller.abort())
      }
    }
    diagnosticsChannel.subscribe('http.client.response.finish', abortOnceReading)
    try {
      expect(await fetchDirect('page', 64 * 1024, controller.signal)).toBeNull()
      await closed
    } finally {
      diagnosticsChannel.unsubscribe('http.client.response.finish', abortOnceReading)
    }
  })
})
