import { rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { afterEach, expect, it, vi } from 'vitest'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import { PROXY_ENVIRONMENT_KEYS } from '../../shared/network/network-proxy'
import { listeningPort } from '../../shared/network/websocket/connect-proxy.test-fixture'
import { connectorAskerImages } from './connector-asker-images'

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
const CONVERSATION = { source: 'slack', externalId: 'T1:C1:1.0:UBOT' }

let dir: string | undefined
afterEach(async () => {
  if (dir) {
    await rm(dir, { recursive: true, force: true })
    dir = undefined
  }
})

function asker(text: string, messageRef: string): ConnectorAsker {
  return {
    name: 'Alice',
    userId: 'U1',
    role: 'owner',
    place: { kind: 'public_channel', id: 'C1' },
    context: [],
    text,
    messageRef
  }
}

function streamFetch(byUrl: Record<string, Buffer>): typeof fetch {
  return async (input: string | URL | Request): Promise<Response> => {
    const bytes = byUrl[String(input)]
    if (!bytes) {
      return new Response(null, { status: 404 })
    }
    return new Response(new Uint8Array(bytes), { status: 200 })
  }
}

function downloadImage(url: string, fetch?: typeof globalThis.fetch, fileId = 'F1') {
  const fetchImages = connectorAskerImages({
    read: async () => ({
      ok: true,
      value: { ok: true, result: { download: { url, ticket: 'ticket' } } }
    }),
    store: async (name) => name,
    fetch
  })
  return fetchImages({
    botId: 'bot-1',
    conversation: CONVERSATION,
    asker: asker(`[image: one.png, file ${fileId}]`, 'slack:T1:C1:1.0'),
    signal: new AbortController().signal
  })
}

it('uses the headless proxy and stops at the first redirect for a ticketed image', async () => {
  const requests: [string | undefined, string | undefined][] = []
  const proxy = createServer((req, res) => {
    requests.push([req.url, req.headers.authorization])
    if (requests.length === 1) {
      res.writeHead(302, { location: '/redirected' }).end()
    } else {
      res.end(PNG_BYTES)
    }
  })
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))
  try {
    for (const key of PROXY_ENVIRONMENT_KEYS) {
      vi.stubEnv(key, '')
    }
    vi.stubEnv('HTTP_PROXY', `http://127.0.0.1:${listeningPort(proxy)}`)
    const url = 'http://files.invalid/one.png'
    expect(await downloadImage(url)).toEqual([])
    expect(requests).toEqual([[url, 'Bearer ticket']])
  } finally {
    vi.unstubAllEnvs()
    await new Promise<void>((resolve) => proxy.close(() => resolve()))
  }
})

it('refuses non-web image URLs before sending the ticket', async () => {
  const request = vi.fn(streamFetch({}))
  expect(await downloadImage('file:///image.png', request)).toEqual([])
  expect(request).not.toHaveBeenCalled()
})

it('downloads connector image ids containing hyphens and underscores', async () => {
  const fileId = 'F-1_A'
  const read = vi.fn(async ({ fileId: requested }: { fileId: string }) => ({
    ok: true as const,
    value: {
      ok: true as const,
      result: { download: { url: 'https://files.invalid/one.png', ticket: requested } }
    }
  }))
  const fetchImages = connectorAskerImages({
    read,
    store: async (name) => name,
    fetch: streamFetch({ 'https://files.invalid/one.png': PNG_BYTES })
  })

  expect(
    await fetchImages({
      botId: 'bot-1',
      conversation: CONVERSATION,
      asker: asker(`[image: one.png, file ${fileId}]`, 'slack:T1:C1:1.0'),
      signal: new AbortController().signal
    })
  ).toEqual(['F-1_A.png'])
  expect(read).toHaveBeenCalledWith(expect.objectContaining({ fileId }), expect.any(AbortSignal))
})
