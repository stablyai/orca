import { createServer, type Server } from 'node:http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_MEDIA_STREAM_PATH } from '#shared/file-preview/runtime-media-stream'
import { RuntimeMediaStreams } from '../../../files/runtime-media-streams'
import { withMediaStreams } from './media-stream-handler'

const bytes = Buffer.from(Array.from({ length: 1_300_000 }, (_, index) => index % 251))
let streams: RuntimeMediaStreams
let server: Server
let base: string
let mtime: number
let granted: boolean
const readChunk = vi.fn(async (offset: number, length: number) => {
  const page = bytes.subarray(offset, offset + length)
  return {
    contentBase64: page.toString('base64'),
    bytesRead: page.length,
    eof: offset + page.length >= bytes.length
  }
})

const open = (clientId = 'device-1') =>
  streams.open({
    clientId,
    key: 'id:wt\0clip.mp4',
    mimeType: 'video/mp4',
    source: {
      stat: async () => {
        if (!granted) {
          throw new Error('terminal_file_grant_expired')
        }
        return { size: bytes.length, isDirectory: false, mtime }
      },
      readChunk
    }
  })

beforeEach(async () => {
  mtime = 1
  granted = true
  readChunk.mockClear()
  streams = new RuntimeMediaStreams()
  server = createServer(withMediaStreams((_request, response) => response.end('next'), streams))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') {
    throw new Error('The test server has no TCP port')
  }
  base = `http://127.0.0.1:${address.port}`
})

afterEach(async () => {
  vi.useRealTimers()
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
})

describe('media streams over HTTP', () => {
  it('serves the exact bytes of a requested range', async () => {
    const { token } = await open()
    const part = await fetch(`${base}${RUNTIME_MEDIA_STREAM_PATH}${token}`, {
      headers: { range: 'bytes=600000-1200099' }
    })
    expect(part.status).toBe(206)
    expect(part.headers.get('content-range')).toBe('bytes 600000-1200099/1300000')
    expect(Buffer.from(await part.arrayBuffer()).equals(bytes.subarray(600000, 1200100))).toBe(true)
  })

  it('keeps the URL while the file is unchanged and replaces it once it changes', async () => {
    const first = await open()
    expect((await open()).token).toBe(first.token)
    expect((await open('device-2')).token).not.toBe(first.token)
    mtime = 2
    expect((await fetch(`${base}${RUNTIME_MEDIA_STREAM_PATH}${first.token}`)).status).toBe(404)
    expect((await open()).token).not.toBe(first.token)
  })

  it('issues a new URL once the file grant behind the old one lapsed', async () => {
    const { token } = await open()
    granted = false
    expect((await fetch(`${base}${RUNTIME_MEDIA_STREAM_PATH}${token}`)).status).toBe(404)
    granted = true
    expect((await open()).token).not.toBe(token)
  })

  it('refuses unknown tokens, other sites and writes, and passes other paths on', async () => {
    const { token } = await open()
    const url = `${base}${RUNTIME_MEDIA_STREAM_PATH}${token}`
    expect((await fetch(`${base}${RUNTIME_MEDIA_STREAM_PATH}nope`)).status).toBe(404)
    expect((await fetch(url, { method: 'POST' })).status).toBe(405)
    expect((await fetch(url, { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403)
    expect(await (await fetch(`${base}/web-index.html`)).text()).toBe('next')
    expect(readChunk).not.toHaveBeenCalled()
  })

  it('ends a disconnected device access after the reconnect grace', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { token } = await open()
    streams.releaseClient('device-1')
    expect(await streams.resolve(token)).not.toBeNull()
    expect((await open()).token).toBe(token)
    vi.setSystemTime(Date.now() + 60_000)
    expect(await streams.resolve(token)).not.toBeNull()
    streams.releaseClient('device-1')
    vi.setSystemTime(Date.now() + 60_000)
    expect(await streams.resolve(token)).toBeNull()
  })
})
