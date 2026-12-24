import { createServer, type IncomingHttpHeaders } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { localFile, uploadFile } from './slack-action-files'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const PAGE = Buffer.from(
  '<!doctype html><html><head><meta charset="windows-1252"><title>Caf\xe9</title></head></html>',
  'latin1'
)

let dir: string
let url: string
let close: (() => Promise<void>) | undefined
const received: { headers: IncomingHttpHeaders; body: Buffer }[] = []

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-slack-upload-'))
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      received.push({ headers: request.headers, body: Buffer.concat(chunks) })
      response.end('OK')
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('the upload server has no port')
  }
  url = `http://127.0.0.1:${address.port}/upload/v1/slot`
  close = () => new Promise((resolve) => server.close(() => resolve()))
})

afterAll(async () => {
  await close?.()
  await rm(dir, { recursive: true, force: true })
})

async function upload(name: string, bytes: Buffer) {
  await writeFile(join(dir, name), bytes)
  received.length = 0
  await uploadFile(url, await localFile(dir, name))
  expect(received).toHaveLength(1)
  return received[0]
}

describe('uploadFile', () => {
  it.each(['report.html', 'REPORT.HTM'])('sends %s as text/html', async (name) => {
    const sent = await upload(name, PAGE)
    expect(sent.headers['content-type']).toBe('text/html')
    expect(sent.body.equals(PAGE)).toBe(true)
  })

  it.each([
    ['chart.png', PNG],
    ['dump.bin', PNG],
    ['notes.xyz', PAGE],
    ['page.html.txt', PAGE]
  ])('sends %s untyped, as before', async (name, bytes) => {
    const sent = await upload(name, bytes)
    expect(sent.headers['content-type']).toBeUndefined()
    expect(sent.body.equals(bytes)).toBe(true)
  })
})

it('sends an HTML page as Slack reads it and leaves the file on disk as it was', async () => {
  const page = '<style>\n.text{}\n</style>'
  const sent = await upload('styled.html', Buffer.from(page))
  expect(sent.body.toString()).toBe('<style> .text{}\n</style>')
  expect(await readFile(join(dir, 'styled.html'), 'utf8')).toBe(page)
})

it('refuses a file that grew since it was staged, before anything is sent', async () => {
  await writeFile(join(dir, 'grown.html'), PAGE)
  const file = await localFile(dir, 'grown.html')
  await writeFile(file.path, Buffer.concat([PAGE, PAGE]))
  received.length = 0
  await expect(uploadFile(url, file)).rejects.toMatchObject({ code: 'invalid_argument' })
  expect(received).toHaveLength(0)
})

describe('localFile from a shell that set ORCA_CLI_CWD', () => {
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!

  afterEach(() => {
    Object.defineProperty(process, 'platform', realPlatform)
    vi.unstubAllEnvs()
  })

  it('reads a file for a WSL bridge shell but still refuses a shell with no WSL distro', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    await writeFile(join(dir, 'note.txt'), 'hi')
    vi.stubEnv('ORCA_CLI_CWD', dir)
    vi.stubEnv('ORCA_CLI_WSL_DISTRO', 'Ubuntu')

    await expect(localFile(dir, 'note.txt')).resolves.toMatchObject({ name: 'note.txt', size: 2 })

    vi.stubEnv('ORCA_CLI_WSL_DISTRO', '')
    await expect(localFile(dir, 'note.txt')).rejects.toMatchObject({ code: 'invalid_environment' })
  })
})
