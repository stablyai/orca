import { beforeEach, describe, expect, it } from 'vitest'
import worker from '../src/index'
import type { Env } from '../src/env'
import { memoryBucket, type MemoryBucket } from './r2-memory'

const ORIGIN = 'https://downloads.test.invalid'
const TOKEN = 't'.repeat(40)

let bucket: MemoryBucket
let env: Env

beforeEach(() => {
  bucket = memoryBucket()
  env = { DOWNLOADS: bucket, UPLOAD_TOKEN: TOKEN, KEEP_RELEASES: '3' }
})

function call(method: string, path: string, init: { token?: string | null; body?: BodyInit; headers?: Record<string, string> } = {}) {
  const headers = new Headers(init.headers)
  const token = init.token === undefined ? TOKEN : init.token
  if (token) { headers.set('authorization', `Bearer ${token}`) }
  return worker.fetch(new Request(`${ORIGIN}${path}`, { method, headers, body: init.body }), env)
}

async function upload(version: string, name: string, chunks: string[]) {
  const created = await call('POST', `/downloads/_upload/${version}/${name}`)
  expect(created.status).toBe(201)
  const { uploadId } = (await created.json()) as { uploadId: string }
  const parts = []
  for (const [index, chunk] of chunks.entries()) {
    const response = await call('PUT', `/downloads/_upload/${version}/${name}?uploadId=${uploadId}&partNumber=${index + 1}`, { body: chunk })
    expect(response.status).toBe(200)
    parts.push(await response.json())
  }
  const done = await call('POST', `/downloads/_upload/${version}/${name}?uploadId=${uploadId}`, { body: JSON.stringify({ parts }) })
  expect(done.status).toBe(200)
}

async function publish() {
  const response = await call('POST', '/downloads/_publish')
  expect(response.status).toBe(200)
  return (await response.json()) as { releases: string[]; removed: string[] }
}

describe('uploads', () => {
  it('refuses requests without the upload token', async () => {
    expect((await call('POST', '/downloads/_upload/v1.0.0/a.dmg', { token: null })).status).toBe(401)
    expect((await call('POST', '/downloads/_upload/v1.0.0/a.dmg', { token: 'wrong' })).status).toBe(401)
    expect((await call('POST', '/downloads/_publish', { token: null })).status).toBe(401)
  })

  it('refuses uploads when the Worker has no token configured', async () => {
    env.UPLOAD_TOKEN = undefined
    expect((await call('POST', '/downloads/_upload/v1.0.0/a.dmg')).status).toBe(401)
  })

  it('rejects versions and names outside the layout', async () => {
    expect((await call('POST', '/downloads/_upload/1.0.0/a.dmg')).status).toBe(400)
    expect((await call('POST', '/downloads/_upload/v1.0.0/..dmg')).status).toBe(400)
    expect((await call('POST', '/downloads/_upload/v1.0.0/a%2Fb.dmg')).status).toBe(400)
  })

  it('joins multipart uploads in part order', async () => {
    await upload('v1.0.0', 'topo-macos-arm64.dmg', ['abc', 'def'])
    const response = await call('GET', '/downloads/v1.0.0/topo-macos-arm64.dmg', { token: null })
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('abcdef')
    expect(response.headers.get('content-type')).toBe('application/x-apple-diskimage')
    expect(response.headers.get('content-disposition')).toContain('topo-macos-arm64.dmg')
  })
})

describe('retention', () => {
  it('keeps the three newest releases by version, not by upload order', async () => {
    for (const version of ['v1.4.9', 'v1.4.10', 'v1.4.8', 'v1.4.11', 'v1.3.99']) {
      await upload(version, 'topo-macos-arm64.dmg', ['x'])
      await upload(version, 'latest-mac.yml', ['y'])
    }
    const result = await publish()
    expect(result.releases).toEqual(['v1.4.11', 'v1.4.10', 'v1.4.9'])
    expect(result.removed.sort()).toEqual(['v1.3.99', 'v1.4.8'])
    expect(bucket.keys().filter((key) => key.startsWith('v1.4.8/') || key.startsWith('v1.3.99/'))).toEqual([])
    expect(bucket.keys()).toContain('v1.4.9/latest-mac.yml')
  })

  it('lists files per release in index.json', async () => {
    await upload('v2.0.0', 'topo-macos-arm64.dmg', ['1234'])
    await publish()
    const catalog = await (await call('GET', '/downloads/index.json', { token: null })).json()
    expect(catalog).toMatchObject({ releases: [{ version: 'v2.0.0', files: [{ name: 'topo-macos-arm64.dmg', size: 4 }] }] })
  })
})

describe('reading', () => {
  beforeEach(async () => {
    await upload('v1.0.0', 'topo-windows-setup.exe', ['win-old'])
    await upload('v1.0.1', 'topo-macos-arm64.dmg', ['mac-new'])
    await publish()
  })

  it('redirects latest to the newest release that has the file', async () => {
    const mac = await call('GET', '/downloads/latest/topo-macos-arm64.dmg', { token: null })
    expect(mac.status).toBe(302)
    expect(mac.headers.get('location')).toBe('/downloads/v1.0.1/topo-macos-arm64.dmg')
    const win = await call('GET', '/downloads/latest/topo-windows-setup.exe', { token: null })
    expect(win.headers.get('location')).toBe('/downloads/v1.0.0/topo-windows-setup.exe')
    expect((await call('GET', '/downloads/latest/missing.dmg', { token: null })).status).toBe(404)
  })

  it('serves byte ranges', async () => {
    const response = await call('GET', '/downloads/v1.0.1/topo-macos-arm64.dmg', { token: null, headers: { range: 'bytes=4-' } })
    expect(response.status).toBe(206)
    expect(response.headers.get('content-range')).toBe('bytes 4-6/7')
    expect(await response.text()).toBe('new')
  })

  it('answers HEAD with the full size', async () => {
    const response = await call('HEAD', '/downloads/v1.0.1/topo-macos-arm64.dmg', { token: null })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-length')).toBe('7')
  })

  it('renders installers on the page, each from its newest release', async () => {
    const html = await (await call('GET', '/downloads/', { token: null })).text()
    expect(html).toContain('href="/downloads/v1.0.1/topo-macos-arm64.dmg"')
    expect(html).toContain('href="/downloads/v1.0.0/topo-windows-setup.exe"')
    expect(html).not.toContain('topo-macos-x64.dmg')
  })

  it('lists only installers, not updater files', async () => {
    await upload('v1.0.1', 'latest-mac.yml', ['y'])
    await upload('v1.0.1', 'Topo-1.0.1-arm64-mac.zip', ['z'])
    await publish()
    const html = await (await call('GET', '/downloads/', { token: null })).text()
    expect(html).not.toContain('latest-mac.yml')
    expect(html).not.toContain('.zip')
  })

  it('redirects the bare path to the page', async () => {
    const response = await call('GET', '/downloads', { token: null })
    expect(response.status).toBe(301)
    expect(response.headers.get('location')).toBe('/downloads/')
  })

  it('rejects writes on public paths', async () => {
    expect((await call('PUT', '/downloads/v1.0.1/topo-macos-arm64.dmg')).status).toBe(405)
  })
})
