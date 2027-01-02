import { request as httpRequest } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { INERT_HTML_FRAME_HEAD } from '#shared/markdown/inert-html-frame-head'

vi.mock('electron', () => ({
  app: {
    once: vi.fn()
  },
  shell: {
    openExternal: vi.fn(async () => {})
  }
}))

import {
  createHtmlPreviewServer,
  MAX_HTML_PREVIEW_BYTES
} from './open-html-preview-in-system-browser'

type HttpResponse = {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: string
}

function sendRawRequest(
  targetUrl: string,
  options: { method?: string; hostHeader?: string; pathOverride?: string } = {}
): Promise<HttpResponse> {
  const parsed = new URL(targetUrl)
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port: Number(parsed.port),
        path: options.pathOverride ?? parsed.pathname + parsed.search,
        method: options.method ?? 'GET',
        headers: {
          Host: options.hostHeader ?? parsed.host,
          Connection: 'close'
        }
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8')
          })
        })
      }
    )
    req.on('error', reject)
    req.end()
  })
}

const servers: ReturnType<typeof createHtmlPreviewServer>[] = []

afterEach(async () => {
  while (servers.length > 0) {
    const server = servers.pop()
    if (server) {
      await server.dispose()
    }
  }
})

describe('createHtmlPreviewServer', () => {
  it('serves inert CSP-protected HTML with strict HTTP headers over 127.0.0.1', async () => {
    let openedUrl = ''
    const server = createHtmlPreviewServer({
      openExternalUrl: async (url) => {
        openedUrl = url
      }
    })
    servers.push(server)

    await expect(server.open('<html><body><h1>Hi</h1></body></html>')).resolves.toBe(true)
    expect(openedUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/preview\.html$/)

    const res = await sendRawRequest(openedUrl)
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8')
    expect(res.headers['content-security-policy']).toBe(
      "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; frame-ancestors 'none'"
    )
    expect(res.headers['x-content-type-options']).toBe('nosniff')
    expect(res.headers['referrer-policy']).toBe('no-referrer')
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.body.startsWith(INERT_HTML_FRAME_HEAD)).toBe(true)
    expect(res.body).toContain("form-action 'none'")
    expect(res.body).toContain('<h1>Hi</h1>')

    const headRes = await sendRawRequest(openedUrl, { method: 'HEAD' })
    expect(headRes.status).toBe(200)
    expect(headRes.body).toBe('')
  })

  it('does not double-prepend the inert CSP header when already present', async () => {
    let openedUrl = ''
    const preWrapped = `${INERT_HTML_FRAME_HEAD}<html><body>ok</body></html>`
    const server = createHtmlPreviewServer({
      openExternalUrl: async (url) => {
        openedUrl = url
      }
    })
    servers.push(server)

    await expect(server.open(preWrapped)).resolves.toBe(true)
    const res = await sendRawRequest(openedUrl)
    expect(res.status).toBe(200)
    expect(res.body).toBe(preWrapped)
  })

  it('rejects wrong token, wrong Host header, query strings, and non-GET/HEAD methods', async () => {
    let openedUrl = ''
    const server = createHtmlPreviewServer({
      openExternalUrl: async (url) => {
        openedUrl = url
      }
    })
    servers.push(server)

    await expect(server.open('<html><body>secret</body></html>')).resolves.toBe(true)

    const wrongToken = await sendRawRequest(openedUrl, {
      pathOverride: `/${'0'.repeat(32)}/preview.html`
    })
    expect(wrongToken.status).toBe(404)

    const withQuery = await sendRawRequest(openedUrl, {
      pathOverride: `${new URL(openedUrl).pathname}?x=1`
    })
    expect(withQuery.status).toBe(404)

    const wrongHost = await sendRawRequest(openedUrl, { hostHeader: 'evil.example:80' })
    expect(wrongHost.status).toBe(404)

    const postRes = await sendRawRequest(openedUrl, { method: 'POST' })
    expect(postRes.status).toBe(405)
    expect(postRes.headers.allow).toBe('GET, HEAD')
  })

  it('rejects empty, non-string, and oversized payloads without starting the server', async () => {
    const openExternalUrl = vi.fn(async () => {})
    const server = createHtmlPreviewServer({ openExternalUrl })
    servers.push(server)

    await expect(server.open('')).resolves.toBe(false)
    await expect(server.open('   ')).resolves.toBe(false)
    await expect(server.open(null)).resolves.toBe(false)
    await expect(server.open('a'.repeat(MAX_HTML_PREVIEW_BYTES + 1))).resolves.toBe(false)

    expect(openExternalUrl).not.toHaveBeenCalled()
    expect(server.isListening()).toBe(false)
  })

  it('evicts oldest entries beyond the cap and expires entries after TTL', async () => {
    let clock = 10_000
    const urls: string[] = []
    const server = createHtmlPreviewServer({
      maxEntries: 2,
      ttlMs: 5_000,
      now: () => clock,
      openExternalUrl: async (url) => {
        urls.push(url)
      }
    })
    servers.push(server)

    await expect(server.open('<html><body>one</body></html>')).resolves.toBe(true)
    await expect(server.open('<html><body>two</body></html>')).resolves.toBe(true)
    await expect(server.open('<html><body>three</body></html>')).resolves.toBe(true)

    expect((await sendRawRequest(urls[0]!)).status).toBe(404)
    expect((await sendRawRequest(urls[1]!)).status).toBe(200)
    expect((await sendRawRequest(urls[2]!)).status).toBe(200)

    clock += 5_000
    expect((await sendRawRequest(urls[1]!)).status).toBe(404)
    expect((await sendRawRequest(urls[2]!)).status).toBe(404)
    expect(server.isListening()).toBe(false)
  })

  it('cleans up entry and closes the server when openExternal rejects', async () => {
    const server = createHtmlPreviewServer({
      openExternalUrl: async () => {
        throw new Error('no browser')
      }
    })
    servers.push(server)

    await expect(server.open('<html><body>fail</body></html>')).resolves.toBe(false)
    expect(server.isListening()).toBe(false)
  })

  it('closes cleanly on dispose with no listening socket left behind', async () => {
    const server = createHtmlPreviewServer({
      openExternalUrl: async () => {}
    })
    servers.push(server)

    await expect(server.open('<html><body>ok</body></html>')).resolves.toBe(true)
    expect(server.isListening()).toBe(true)
    await server.dispose()
    expect(server.isListening()).toBe(false)
  })
})
