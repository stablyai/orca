import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type Server
} from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createStaticWebClientHandler } from './static-web-client-handler'

type HttpReply = {
  statusCode: number
  headers: IncomingHttpHeaders
  body: Buffer
}

function sendRequest(
  port: number,
  method: 'GET' | 'HEAD',
  path: string,
  headers: Record<string, string> = {}
): Promise<HttpReply> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks)
        })
      })
    })
    req.on('error', reject)
    req.end()
  })
}

describe('static web client gzip negotiation', () => {
  let root: string
  let server: Server
  let port: number
  const largeScript = Buffer.from(
    `export const payload = ${JSON.stringify('orca-'.repeat(4000))};\n`
  )
  const smallScript = Buffer.from('export const tiny = 1;\n')
  const pngBytes = Buffer.alloc(4096, 0x89)

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-static-web-client-'))
    await mkdir(join(root, 'assets'), { recursive: true })
    await writeFile(join(root, 'assets', 'app.js'), largeScript)
    await writeFile(join(root, 'assets', 'small.js'), smallScript)
    await writeFile(join(root, 'assets', 'logo.png'), pngBytes)
    server = createServer(createStaticWebClientHandler(root))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected TCP address for static web client test server')
    }
    port = address.port
  })

  afterAll(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(root, { recursive: true, force: true })
  })

  it('compresses compressible assets with gzip and round-trips exact bytes', async () => {
    const reply = await sendRequest(port, 'GET', '/assets/app.js', {
      'Accept-Encoding': 'br, gzip;q=0.8'
    })

    expect(reply.statusCode).toBe(200)
    expect(reply.headers['content-encoding']).toBe('gzip')
    expect(reply.headers.vary).toBe('Accept-Encoding')
    expect(reply.headers['content-length']).toBeUndefined()
    expect(reply.body.length).toBeLessThan(largeScript.length)
    expect(gunzipSync(reply.body).equals(largeScript)).toBe(true)
  })

  it.each([
    ['absent header', {}],
    ['br only', { 'Accept-Encoding': 'br' }],
    ['gzip param before q=0', { 'Accept-Encoding': 'gzip; level=6; q=0' }],
    ['malformed q-value', { 'Accept-Encoding': 'gzip;q=invalid' }],
    ['duplicate disabling gzip', { 'Accept-Encoding': 'gzip, gzip;q=0' }]
  ])('sends uncompressed bytes with Vary when %s', async (_label, headers) => {
    const reply = await sendRequest(port, 'GET', '/assets/app.js', headers)

    expect(reply.statusCode).toBe(200)
    expect(reply.headers['content-encoding']).toBeUndefined()
    expect(reply.headers.vary).toBe('Accept-Encoding')
    expect(reply.headers['content-length']).toBe(String(largeScript.length))
    expect(reply.body.equals(largeScript)).toBe(true)
  })

  it('matches GET headers on HEAD without sending a body or raw Content-Length', async () => {
    const gzipHead = await sendRequest(port, 'HEAD', '/assets/app.js', {
      'Accept-Encoding': 'gzip'
    })
    expect(gzipHead.statusCode).toBe(200)
    expect(gzipHead.headers['content-encoding']).toBe('gzip')
    expect(gzipHead.headers.vary).toBe('Accept-Encoding')
    expect(gzipHead.headers['content-length']).toBeUndefined()
    expect(gzipHead.body.length).toBe(0)

    const plainHead = await sendRequest(port, 'HEAD', '/assets/app.js', {
      'Accept-Encoding': 'identity'
    })
    expect(plainHead.statusCode).toBe(200)
    expect(plainHead.headers['content-encoding']).toBeUndefined()
    expect(plainHead.headers.vary).toBe('Accept-Encoding')
    expect(plainHead.headers['content-length']).toBe(String(largeScript.length))
    expect(plainHead.body.length).toBe(0)
  })

  it('skips compression and Vary for already-compressed and small assets', async () => {
    const pngReply = await sendRequest(port, 'GET', '/assets/logo.png', {
      'Accept-Encoding': 'gzip'
    })
    expect(pngReply.statusCode).toBe(200)
    expect(pngReply.headers['content-encoding']).toBeUndefined()
    expect(pngReply.headers.vary).toBeUndefined()
    expect(pngReply.headers['content-length']).toBe(String(pngBytes.length))
    expect(pngReply.body.equals(pngBytes)).toBe(true)

    const smallReply = await sendRequest(port, 'GET', '/assets/small.js', {
      'Accept-Encoding': 'gzip'
    })
    expect(smallReply.statusCode).toBe(200)
    expect(smallReply.headers['content-encoding']).toBeUndefined()
    expect(smallReply.headers.vary).toBeUndefined()
    expect(smallReply.headers['content-length']).toBe(String(smallScript.length))
    expect(smallReply.body.equals(smallScript)).toBe(true)
  })
})
