import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Store } from '../persistence/loading-store/store'
import type { RemoteFilePreviewAddress } from '../../shared/file-preview/remote-file-preview-address'
import type { PreviewSender } from './preview-grant-registry'
import { mintPreviewUrl } from './preview-grant-registry'
import type * as RemoteFilePreviewReader from './remote-file-preview-reader'

const remoteMocks = vi.hoisted(() => ({
  statRemotePreviewFile: vi.fn(),
  readRemotePreviewChunk: vi.fn(),
  readRemotePreviewRange: vi.fn(),
  assertRemoteChunkReadsSupported: vi.fn(),
  renewRemotePreviewGrant: vi.fn()
}))

vi.mock('electron', () => ({
  protocol: { handle: vi.fn() }
}))

vi.mock('./remote-file-preview-reader', async (importOriginal) => {
  const actual = await importOriginal<typeof RemoteFilePreviewReader>()
  return {
    ...actual,
    statRemotePreviewFile: remoteMocks.statRemotePreviewFile,
    readRemotePreviewChunk: remoteMocks.readRemotePreviewChunk,
    readRemotePreviewRange: remoteMocks.readRemotePreviewRange,
    assertRemoteChunkReadsSupported: remoteMocks.assertRemoteChunkReadsSupported,
    renewRemotePreviewGrant: remoteMocks.renewRemotePreviewGrant
  }
})

import { handleMediaPreviewRequest } from './media-preview-protocol'
import { readPreviewGrantRange } from './preview-grant-range-read'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: remote preview grants never touch the local store.
const dummyStore = {} as Store

const emitters: EventEmitter[] = []
let nextSenderId = 100

function createSender(): PreviewSender {
  const emitter = new EventEmitter()
  emitters.push(emitter)
  return Object.assign(emitter, { id: nextSenderId++ })
}

function remoteTarget(relativePath: string): { remote: RemoteFilePreviewAddress } {
  return {
    remote: {
      environmentId: 'env-win',
      worktree: 'wt-1',
      relativePath,
      expectedEnvironmentPairingRevision: 1
    }
  }
}

const unchanged = { size: 4096, mtime: 1_700_000_000_000, ctime: 1_700_000_000_000 }

afterEach(() => {
  for (const emitter of emitters.splice(0)) {
    emitter.emit('destroyed')
  }
  vi.clearAllMocks()
})

describe('preview grant revision stability', () => {
  it('keeps the same mediaUrl across unchanged reloads for remote PDF, image, and audio previews', () => {
    const sender = createSender()
    const previews = [
      { path: 'docs/spec.pdf', preview: { kind: 'pdf' as const, mimeType: 'application/pdf' } },
      { path: 'assets/diagram.png', preview: { kind: 'image' as const, mimeType: 'image/png' } },
      { path: 'audio/clip.mp3', preview: { kind: 'audio' as const, mimeType: 'audio/mpeg' } }
    ]

    for (const { path, preview } of previews) {
      const target = remoteTarget(path)
      const first = mintPreviewUrl(sender, target, dummyStore, preview, unchanged)
      const second = mintPreviewUrl(sender, target, dummyStore, preview, { ...unchanged })
      expect(second.mediaUrl).toBe(first.mediaUrl)
      expect(second.size).toBe(unchanged.size)
    }
  })

  it('mints a fresh revision on the same token when size, mtime, or ctime changes', () => {
    const sender = createSender()
    const target = remoteTarget('docs/spec.pdf')
    const preview = { kind: 'pdf' as const, mimeType: 'application/pdf' }
    const first = mintPreviewUrl(sender, target, dummyStore, preview, unchanged)
    const tokenPrefix = first.mediaUrl.split('?')[0]

    const changedSize = mintPreviewUrl(sender, target, dummyStore, preview, {
      ...unchanged,
      size: unchanged.size + 1
    })
    const changedMtime = mintPreviewUrl(sender, target, dummyStore, preview, {
      ...unchanged,
      size: unchanged.size + 1,
      mtime: unchanged.mtime + 1000
    })
    const changedCtime = mintPreviewUrl(sender, target, dummyStore, preview, {
      ...unchanged,
      size: unchanged.size + 1,
      mtime: unchanged.mtime + 1000,
      ctime: unchanged.ctime + 1000
    })

    expect(changedSize.mediaUrl).not.toBe(first.mediaUrl)
    expect(changedSize.mediaUrl.split('?')[0]).toBe(tokenPrefix)
    expect(changedMtime.mediaUrl).not.toBe(changedSize.mediaUrl)
    expect(changedMtime.mediaUrl.split('?')[0]).toBe(tokenPrefix)
    expect(changedCtime.mediaUrl).not.toBe(changedMtime.mediaUrl)
    expect(changedCtime.mediaUrl.split('?')[0]).toBe(tokenPrefix)
  })

  it('mints a fresh revision after a failed remote media request so reload can recover', async () => {
    const sender = createSender()
    const target = remoteTarget('audio/clip.mp3')
    const preview = { kind: 'audio' as const, mimeType: 'audio/mpeg' }
    const first = mintPreviewUrl(sender, target, dummyStore, preview, unchanged)

    remoteMocks.readRemotePreviewChunk.mockRejectedValueOnce(new Error('remote host disconnected'))
    const response = await handleMediaPreviewRequest(
      new Request(first.mediaUrl, { headers: { range: 'bytes=0-15' } })
    )
    expect(response.status).toBe(206)
    await expect(response.arrayBuffer()).rejects.toThrow()

    const retried = mintPreviewUrl(sender, target, dummyStore, preview, { ...unchanged })
    expect(retried.mediaUrl).not.toBe(first.mediaUrl)
    expect(retried.mediaUrl.split('?')[0]).toBe(first.mediaUrl.split('?')[0])
  })

  it('mints a fresh revision after a failed remote PDF range read so reload can recover', async () => {
    const sender = createSender()
    const target = remoteTarget('docs/spec.pdf')
    const preview = { kind: 'pdf' as const, mimeType: 'application/pdf' }
    const first = mintPreviewUrl(sender, target, dummyStore, preview, unchanged)

    remoteMocks.readRemotePreviewRange.mockRejectedValueOnce(new Error('chunk read failed'))
    await expect(readPreviewGrantRange(sender, first.mediaUrl, 0, 1024)).rejects.toThrow(
      'chunk read failed'
    )

    const retried = mintPreviewUrl(sender, target, dummyStore, preview, { ...unchanged })
    expect(retried.mediaUrl).not.toBe(first.mediaUrl)
    expect(retried.mediaUrl.split('?')[0]).toBe(first.mediaUrl.split('?')[0])
  })

  it('keeps a newer minted revision when an in-flight PDF range read from an older revision fails', async () => {
    const sender = createSender()
    const target = remoteTarget('docs/spec.pdf')
    const preview = { kind: 'pdf' as const, mimeType: 'application/pdf' }
    const first = mintPreviewUrl(sender, target, dummyStore, preview, unchanged)

    let failOldRead: ((error: Error) => void) | undefined
    remoteMocks.readRemotePreviewRange.mockImplementationOnce(
      () =>
        new Promise<Uint8Array>((_resolve, reject) => {
          failOldRead = reject
        })
    )
    const oldRead = readPreviewGrantRange(sender, first.mediaUrl, 0, 1024)
    await vi.waitFor(() => {
      expect(failOldRead).toBeDefined()
    })

    const updatedSnapshot = { ...unchanged, size: unchanged.size + 512, mtime: unchanged.mtime + 1 }
    const newer = mintPreviewUrl(sender, target, dummyStore, preview, updatedSnapshot)
    expect(newer.mediaUrl).not.toBe(first.mediaUrl)

    failOldRead!(new Error('stale chunk failed'))
    await expect(oldRead).rejects.toThrow('stale chunk failed')

    // Unchanged reload of the newer snapshot must still reuse the newer revision.
    const reloaded = mintPreviewUrl(sender, target, dummyStore, preview, { ...updatedSnapshot })
    expect(reloaded.mediaUrl).toBe(newer.mediaUrl)

    // A failure on the newer revision itself still clears it for recovery.
    remoteMocks.readRemotePreviewRange.mockRejectedValueOnce(new Error('newer chunk failed'))
    await expect(readPreviewGrantRange(sender, newer.mediaUrl, 0, 1024)).rejects.toThrow(
      'newer chunk failed'
    )
    const recovered = mintPreviewUrl(sender, target, dummyStore, preview, { ...updatedSnapshot })
    expect(recovered.mediaUrl).not.toBe(newer.mediaUrl)
  })

  it('keeps the revision when a remote media request is merely aborted (e.g., player seek)', async () => {
    const sender = createSender()
    const target = remoteTarget('audio/clip.mp3')
    const preview = { kind: 'audio' as const, mimeType: 'audio/mpeg' }
    const first = mintPreviewUrl(sender, target, dummyStore, preview, unchanged)

    const controller = new AbortController()
    remoteMocks.readRemotePreviewChunk.mockImplementationOnce(
      (_remote: unknown, _offset: number, _length: number, signal: AbortSignal) =>
        new Promise<Uint8Array>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
          controller.abort()
        })
    )
    const response = await handleMediaPreviewRequest(
      new Request(first.mediaUrl, { headers: { range: 'bytes=0-15' }, signal: controller.signal })
    )
    await response.arrayBuffer().catch(() => undefined)

    const reloaded = mintPreviewUrl(sender, target, dummyStore, preview, { ...unchanged })
    expect(reloaded.mediaUrl).toBe(first.mediaUrl)
  })
})
