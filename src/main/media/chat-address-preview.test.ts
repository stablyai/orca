import { EventEmitter, once } from 'node:events'
import { createServer, type Server, type RequestListener } from 'node:http'
import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { BrowserWindow, IpcMainInvokeEvent, WebContents } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { previewChatAddress, registerChatAddressPreviewHandlers } from './chat-address-preview'
import { handleChatAddressPreviewRequest } from './chat-address-preview-protocol'
import {
  createChatPreviewGrant,
  getChatPreviewGrant,
  isAllowedChatPreviewRequest,
  releaseOwnedChatPreview
} from './chat-address-preview-grants'
import { CHAT_PREVIEW_MAX_TEXT_BYTES } from './chat-address-preview-content'
import type { ChatAddressPreviewResult } from '../../shared/file-preview/chat-address-preview'
import {
  registerAppWindow,
  resetAppWindowRegistryForTests,
  type AppWindowKind
} from '../window/app-window-registry'

const { realpathOverride, ipcHandle } = vi.hoisted(() => ({
  realpathOverride: vi.fn<(path: string) => Promise<string> | undefined>(),
  ipcHandle: vi.fn()
}))
vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => null },
  ipcMain: { handle: ipcHandle },
  protocol: { handle: vi.fn() },
  session: { defaultSession: { resolveProxy: async () => 'DIRECT' } }
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    realpath: (path: string) => realpathOverride(path) ?? actual.realpath(path)
  }
})

function owner(id: number) {
  const events = new EventEmitter()
  const frame = {}
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture implements every WebContents member consumed by preview grants.
  const sender = Object.assign(events, {
    id,
    mainFrame: frame,
    isDestroyed: () => false,
    getType: () => 'window',
    getURL: () => 'file:///app/index.html'
  }) as WebContents
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: preview handlers read only these sender and frame fields.
  return { sender, senderFrame: frame } as IpcMainInvokeEvent
}

function registerWindow(id: number, kind: AppWindowKind) {
  // Separate emitters keep the registry's own listeners off the grant owner under test.
  const webContents = Object.assign(new EventEmitter(), { id, isDestroyed: () => false })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the registry reads only these window members.
  const window = Object.assign(new EventEmitter(), {
    webContents,
    isDestroyed: () => false
  }) as unknown as BrowserWindow
  registerAppWindow(window, { kind, restore: 'none' })
}

let directory: string
let sender: IpcMainInvokeEvent
let servers: Server[]
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=',
  'base64'
)

beforeEach(async () => {
  vi.clearAllMocks()
  directory = await realpath(await mkdtemp(join(tmpdir(), 'orca-address-preview-')))
  sender = owner(700)
  vi.stubEnv('ELECTRON_RENDERER_URL', '')
  resetAppWindowRegistryForTests()
  registerWindow(sender.sender.id, 'main')
  servers = []
})

afterEach(async () => {
  sender.sender.emit('destroyed')
  resetAppWindowRegistryForTests()
  vi.unstubAllEnvs()
  for (const server of servers) {
    server.closeAllConnections()
    const closed = once(server, 'close')
    server.close()
    await closed
  }
  await rm(directory, { recursive: true, force: true })
})

async function serve(listener: RequestListener): Promise<string> {
  const server = createServer(listener)
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Missing fixture server address')
  }
  return `http://127.0.0.1:${address.port}/extensionless`
}

function readyUrl(result: ChatAddressPreviewResult): string {
  if (result.status !== 'ready' || !result.url) {
    throw new Error(`Expected preview URL: ${JSON.stringify(result)}`)
  }
  return result.url
}

describe('desktop address preview resources', () => {
  it('reads named local UTF-8 and Markdown without workspace or remote routing', async () => {
    const filePath = join(directory, 'notes with spaces.md')
    await writeFile(filePath, '# Hello\nA local document.')
    expect(await previewChatAddress(sender, { id: 'notes', source: filePath })).toMatchObject({
      status: 'ready',
      kind: 'markdown',
      content: '# Hello\nA local document.'
    })
  })

  it('returns image bytes through a grant and revokes the URL on release', async () => {
    const path = join(directory, 'photo')
    await writeFile(path, png)
    const result = await previewChatAddress(sender, { id: 'image', source: path })
    const url = readyUrl(result)
    const response = await handleChatAddressPreviewRequest(new Request(url, { referrer: '' }))
    expect(response.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(await response.arrayBuffer())).toEqual(png)
    releaseOwnedChatPreview(sender.sender.id, 'image')
    expect((await handleChatAddressPreviewRequest(new Request(url))).status).toBe(404)
  })

  it('returns bounded PDF base64 and inert HTML text, not executable document URLs', async () => {
    const pdfPath = join(directory, 'document')
    await writeFile(pdfPath, '%PDF-1.7\nfixture')
    expect(await previewChatAddress(sender, { id: 'pdf', source: pdfPath })).toMatchObject({
      status: 'ready',
      kind: 'pdf',
      content: Buffer.from('%PDF-1.7\nfixture').toString('base64')
    })
    const htmlPath = join(directory, 'index.html')
    await writeFile(htmlPath, '<script>fetch("http://private/")</script>')
    const result = await previewChatAddress(sender, { id: 'html', source: htmlPath })
    expect(result).toMatchObject({ status: 'ready', kind: 'text' })
    expect(result).not.toHaveProperty('url')
  })

  it('does not fully read unknown binary files, and refuses oversized documents and image dimensions', async () => {
    const binary = join(directory, 'archive.bin')
    await writeFile(binary, Buffer.alloc(CHAT_PREVIEW_MAX_TEXT_BYTES + 1))
    expect(await previewChatAddress(sender, { id: 'binary', source: binary })).toMatchObject({
      status: 'ready',
      kind: 'file'
    })
    const text = join(directory, 'large.txt')
    await writeFile(text, Buffer.alloc(CHAT_PREVIEW_MAX_TEXT_BYTES + 1, 65))
    expect(await previewChatAddress(sender, { id: 'text', source: text })).toMatchObject({
      status: 'error',
      message: 'Preview file exceeds the size limit'
    })
    const huge = Buffer.from(png)
    huge.writeUInt32BE(100_000, 16)
    const image = join(directory, 'huge.png')
    await writeFile(image, huge)
    expect(await previewChatAddress(sender, { id: 'huge', source: image })).toMatchObject({
      status: 'error',
      message: 'Image dimensions exceed the preview safety limit'
    })
  })

  it('refuses directories, network shares and untrusted or child-frame IPC callers', async () => {
    expect(await previewChatAddress(sender, { id: 'directory', source: directory })).toMatchObject({
      status: 'error'
    })
    expect(
      await previewChatAddress(sender, { id: 'share', source: '//host/share/file' })
    ).toMatchObject({ status: 'error' })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture replaces only getType to exercise caller rejection before any other member is read.
    const untrusted = {
      ...sender,
      sender: { ...sender.sender, isDestroyed: () => false, getType: () => 'webview' }
    } as IpcMainInvokeEvent
    expect(
      await previewChatAddress(untrusted, { id: 'untrusted', source: directory })
    ).toMatchObject({ status: 'error' })
    expect(
      await previewChatAddress({ ...sender, senderFrame: null }, { id: 'frame', source: directory })
    ).toMatchObject({ status: 'error' })
  })

  it.each([
    ['no window', null, null],
    ['another full window', 701, 'main'],
    ['its companion window', 700, 'dashboard']
  ] as const)(
    'refuses file-document IPC when the registry holds only %s',
    async (_name, id, kind) => {
      resetAppWindowRegistryForTests()
      if (kind) {
        registerWindow(id, kind)
      }
      expect(
        await previewChatAddress(sender, { id: 'unpinned', source: join(directory, 'photo.png') })
      ).toMatchObject({ status: 'error', message: 'Untrusted address preview request' })
      registerChatAddressPreviewHandlers()
      const release = ipcHandle.mock.calls.find(
        ([channel]) => channel === 'fs:releaseAddressPreview'
      )?.[1]
      expect(release).toBeDefined()
      expect(() => release(sender, { id: 'unpinned' })).toThrow('Untrusted address preview release')
    }
  )

  it('authorizes the real requesting owner and refuses navigation/script/origin consumers', async () => {
    const path = join(directory, 'photo.png')
    await writeFile(path, png)
    const url = readyUrl(await previewChatAddress(sender, { id: 'image', source: path }))
    expect(
      isAllowedChatPreviewRequest({ url, webContentsId: sender.sender.id, resourceType: 'image' })
    ).toBe(true)
    expect(isAllowedChatPreviewRequest({ url, webContentsId: 701, resourceType: 'image' })).toBe(
      false
    )
    expect(
      isAllowedChatPreviewRequest({
        url,
        webContentsId: sender.sender.id,
        resourceType: 'mainFrame'
      })
    ).toBe(false)
    expect(
      isAllowedChatPreviewRequest({ url, webContentsId: sender.sender.id, resourceType: 'script' })
    ).toBe(false)
    expect(
      (
        await handleChatAddressPreviewRequest(
          new Request(url, { headers: { Origin: 'https://attacker.example' } })
        )
      ).status
    ).toBe(403)
    releaseOwnedChatPreview(701, 'image')
    expect(getChatPreviewGrant(url)).toBeDefined()
    sender.sender.emit('render-process-gone')
    expect(getChatPreviewGrant(url)).toBeUndefined()
  })

  it('bounds live grants and detaches owner listeners after release', () => {
    for (let index = 0; index < 8; index++) {
      createChatPreviewGrant(sender.sender, `id-${index}`)
    }
    expect(() => createChatPreviewGrant(sender.sender, 'overflow')).toThrow('count limit')
    for (let index = 0; index < 8; index++) {
      releaseOwnedChatPreview(sender.sender.id, `id-${index}`)
    }
    expect(sender.sender.listenerCount('destroyed')).toBe(0)
    expect(sender.sender.listenerCount('did-navigate')).toBe(0)
  })

  it('requires explicit consent before even requesting a private HTTP endpoint', async () => {
    let count = 0
    const source = await serve((_request, response) => {
      count++
      response.setHeader('Content-Type', 'image/png')
      response.end(png)
    })
    expect(await previewChatAddress(sender, { id: 'remote', source })).toMatchObject({
      status: 'permission-required'
    })
    expect(count).toBe(0)
    const result = await previewChatAddress(sender, {
      id: 'remote',
      source,
      allowPrivateNetwork: true
    })
    expect(result).toMatchObject({ status: 'ready', kind: 'image' })
    expect(count).toBe(2)
    const bytes = await (
      await handleChatAddressPreviewRequest(new Request(readyUrl(result), { referrer: '' }))
    ).arrayBuffer()
    expect(Buffer.from(bytes)).toEqual(png)
  })

  it('supports seekable local and HTTP media without buffering the whole recording', async () => {
    const wav = Buffer.alloc(256)
    wav.write('RIFF', 0)
    wav.write('WAVE', 8)
    const file = join(directory, 'recording.wav')
    await writeFile(file, wav)
    const source = await serve((request, response) => {
      const match = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '')
      if (match) {
        const start = Number(match[1])
        const end = Math.min(Number(match[2] || wav.length - 1), wav.length - 1)
        response.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${wav.length}`,
          'Content-Type': 'audio/wav'
        })
        response.end(wav.subarray(start, end + 1))
      } else {
        response.setHeader('Content-Type', 'audio/wav')
        response.end(wav)
      }
    })
    for (const [id, address] of [
      ['local', file],
      ['network', source]
    ]) {
      const url = readyUrl(
        await previewChatAddress(sender, { id, source: address, allowPrivateNetwork: true })
      )
      const response = await handleChatAddressPreviewRequest(
        new Request(url, { referrer: '', headers: { Range: 'bytes=44-63' } })
      )
      expect(response.status).toBe(206)
      expect(response.headers.get('content-range')).toBe('bytes 44-63/256')
      expect(Buffer.from(await response.arrayBuffer())).toEqual(wav.subarray(44, 64))
    }
  })

  it('cancels a pending HTTP read on release and never publishes a late grant', async () => {
    const received = Promise.withResolvers<void>()
    const disconnected = Promise.withResolvers<void>()
    const source = await serve((request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/plain' })
      response.write('waiting')
      request.once('close', disconnected.resolve)
      received.resolve()
    })
    const pending = previewChatAddress(sender, { id: 'pending', source, allowPrivateNetwork: true })
    await received.promise
    releaseOwnedChatPreview(sender.sender.id, 'pending')
    expect(await pending).toMatchObject({ status: 'error' })
    await disconnected.promise
  })

  it('refuses a symlink pointing at a network share', async () => {
    if (process.platform === 'win32') {
      return
    }
    const path = join(directory, 'remote-link')
    await symlink('//server/share/private', path)
    expect(await previewChatAddress(sender, { id: 'link', source: path })).toMatchObject({
      status: 'error',
      message: 'Network-share links cannot be previewed'
    })
  })

  it('does not let a late canceled load revoke a replacement with the same renderer ID', async () => {
    const path = join(directory, 'photo.png')
    await writeFile(path, png)
    const delayed = Promise.withResolvers<string>()
    const admitted = Promise.withResolvers<void>()
    realpathOverride.mockImplementationOnce(() => {
      admitted.resolve()
      return delayed.promise
    })
    const obsolete = previewChatAddress(sender, { id: 'same', source: path })
    await admitted.promise
    const current = await previewChatAddress(sender, { id: 'same', source: path })
    const url = readyUrl(current)
    delayed.resolve(path)
    expect(await obsolete).toMatchObject({ status: 'error' })
    expect(getChatPreviewGrant(url)).toBeDefined()
  })

  it('aborts an active streamed recording when its renderer is destroyed', async () => {
    const wav = Buffer.alloc(256)
    wav.write('RIFF', 0)
    wav.write('WAVE', 8)
    const disconnected = Promise.withResolvers<void>()
    const source = await serve((request, response) => {
      response.setHeader('Content-Type', 'audio/wav')
      if (request.headers.range) {
        response.end(wav)
      } else {
        response.write(wav)
        request.once('close', disconnected.resolve)
      }
    })
    const url = readyUrl(
      await previewChatAddress(sender, { id: 'stream', source, allowPrivateNetwork: true })
    )
    const response = await handleChatAddressPreviewRequest(new Request(url, { referrer: '' }))
    const reader = response.body!.getReader()
    expect((await reader.read()).value?.length).toBeGreaterThan(0)
    sender.sender.emit('destroyed')
    await expect(reader.read()).rejects.toThrow()
    await disconnected.promise
    expect(getChatPreviewGrant(url)).toBeUndefined()
  })

  it('checks ownership and trust on release IPC as well as creation', () => {
    registerChatAddressPreviewHandlers()
    const release = ipcHandle.mock.calls.find(
      ([channel]) => channel === 'fs:releaseAddressPreview'
    )?.[1]
    expect(release).toBeDefined()
    expect(() => release({ ...sender, senderFrame: {} }, { id: 'owned' })).toThrow('Untrusted')
  })
})
