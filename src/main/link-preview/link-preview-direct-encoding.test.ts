import http from 'node:http'
import type { LookupFunction } from 'node:net'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { fetchLinkPreviewResource } from './link-preview-page-fetch'

const SAVED_ENV_KEYS = [
  'HTTP_PROXY',
  'http_proxy',
  'HTTPS_PROXY',
  'https_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy'
] as const

const savedEnv = Object.fromEntries(SAVED_ENV_KEYS.map((key) => [key, process.env[key]]))

const loopbackLookup: LookupFunction = (_hostname, options, callback) => {
  if (options.all) {
    callback(null, [{ address: '127.0.0.1', family: 4 }])
    return
  }
  callback(null, '127.0.0.1', 4)
}

async function startServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<{ port: number; close: () => Promise<void> }> {
  const server = http.createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    port,
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}

describe('fetchLinkPreviewResource direct response decompression', () => {
  beforeEach(() => {
    for (const key of SAVED_ENV_KEYS) {
      delete process.env[key]
    }
  })

  afterEach(() => {
    setMainHttpClient(null)
    for (const key of SAVED_ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = savedEnv[key]
      }
    }
  })

  it('decompresses gzip HTML responses on direct fetches', async () => {
    const html = '<html><head><title>Compressed Page</title></head><body>ok</body></html>'
    const compressed = gzipSync(Buffer.from(html, 'utf8'))
    const server = await startServer((_req, res) => {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-encoding': 'gzip',
        'content-length': String(compressed.length)
      })
      res.end(compressed)
    })

    try {
      const resource = await fetchLinkPreviewResource(`http://preview.example:${server.port}/`, {
        kind: 'page',
        mimeTypes: new Set(['text/html']),
        maxBytes: 64 * 1024,
        signal: AbortSignal.timeout(5_000),
        lookup: loopbackLookup
      })
      expect(resource).not.toBeNull()
      expect(resource?.body.toString('utf8')).toContain('<title>Compressed Page</title>')
    } finally {
      await server.close()
    }
  })

  it('follows redirects even when the redirect response declares an unsupported encoding', async () => {
    const server = await startServer((req, res) => {
      if (req.url === '/old') {
        res.writeHead(302, {
          location: '/new',
          'content-encoding': 'zstd'
        })
        res.end()
        return
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end('<html><head><title>Target</title></head></html>')
    })

    try {
      const resource = await fetchLinkPreviewResource(
        `http://preview.example:${server.port}/old`,
        {
          kind: 'page',
          mimeTypes: new Set(['text/html']),
          maxBytes: 64 * 1024,
          signal: AbortSignal.timeout(5_000),
          lookup: loopbackLookup
        }
      )
      expect(resource).not.toBeNull()
      expect(resource?.body.toString('utf8')).toContain('<title>Target</title>')
    } finally {
      await server.close()
    }
  })

  it('rejects compressed image responses whose decompressed body exceeds maxBytes', async () => {
    const oversized = Buffer.alloc(4096, 0x41)
    const compressed = gzipSync(oversized)
    const server = await startServer((_req, res) => {
      res.writeHead(200, {
        'content-type': 'image/png',
        'content-encoding': 'gzip',
        'content-length': String(compressed.length)
      })
      res.end(compressed)
    })

    try {
      const resource = await fetchLinkPreviewResource(
        `http://preview.example:${server.port}/big.png`,
        {
          kind: 'image',
          mimeTypes: new Set(['image/png']),
          maxBytes: 256,
          signal: AbortSignal.timeout(5_000),
          lookup: loopbackLookup
        }
      )
      expect(resource).toBeNull()
    } finally {
      await server.close()
    }
  })
})
