import { once } from 'node:events'
import http from 'node:http'
import type { LookupFunction } from 'node:net'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchLinkPreviewResource, type LinkPreviewResource } from './link-preview-page-fetch'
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
})
