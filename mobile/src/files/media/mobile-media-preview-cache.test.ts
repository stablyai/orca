import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import { downloadMobileFileMedia, type MobileMediaStat } from './mobile-file-media-download'
import {
  clearMobileMediaPreviewCache,
  createMobileMediaSink,
  lookupCachedMobileMediaUri,
  MOBILE_MEDIA_CACHE_MAX_BYTES,
  MOBILE_MEDIA_CACHE_MAX_ENTRY_BYTES,
  rememberCachedMobileMediaUri
} from './mobile-media-preview-cache'

function createMediaClient(bytes: Uint8Array, initialStat: MobileMediaStat) {
  let stat: MobileMediaStat = { ...initialStat }
  const methods: string[] = []
  const client: MobileFilePreviewRpcSender = {
    sendRequest: async (method, params) => {
      methods.push(method)
      if (method === 'files.stat') {
        return { id: 's', ok: true, result: { ...stat, isDirectory: false } }
      }
      const { offset = 0, length = 0 } =
        typeof params === 'object' && params !== null && 'offset' in params && 'length' in params
          ? { offset: Number(params.offset), length: Number(params.length) }
          : {}
      const slice = bytes.subarray(offset, offset + length)
      return {
        id: 'c',
        ok: true,
        result: {
          contentBase64: Buffer.from(slice).toString('base64'),
          bytesRead: slice.byteLength,
          eof: offset + slice.byteLength >= bytes.byteLength
        }
      }
    }
  }
  return {
    client,
    methods,
    setStat: (next: MobileMediaStat) => {
      stat = { ...next }
    }
  }
}

async function openMedia(
  client: MobileFilePreviewRpcSender,
  mediaKey: string,
  mimeType = 'image/png'
) {
  let release: (() => void) | null = null
  const completed: { stat: MobileMediaStat | null } = { stat: null }
  const controller = new AbortController()
  const uri = await downloadMobileFileMedia(
    client,
    { worktreeId: 'wt-1', relativePath: 'shot.png' },
    () => createMobileMediaSink('shot.png', mimeType),
    controller.signal,
    () => {},
    {
      reuseCached: (stat) => {
        const hit = lookupCachedMobileMediaUri(client, mediaKey, stat)
        if (!hit) {
          return null
        }
        release = hit.release
        return hit.uri
      },
      onCompletedStat: (stat) => {
        completed.stat = stat
      }
    }
  )
  if (!release && completed.stat) {
    release = rememberCachedMobileMediaUri(client, mediaKey, completed.stat, uri)?.release ?? null
  }
  return { uri, release: () => release?.() }
}

describe('mobile media preview cache (#67980)', () => {
  let nextBlobId = 0
  const revoked: string[] = []

  beforeEach(() => {
    nextBlobId = 0
    revoked.length = 0
    clearMobileMediaPreviewCache()
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:mock-${++nextBlobId}`)
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((uri) => {
      revoked.push(uri)
    })
  })

  afterEach(() => {
    clearMobileMediaPreviewCache()
    vi.restoreAllMocks()
  })

  it('reuses cached Blob URI via stat alone, invalidates on stat change or missing ctime, and ref-counts revokes', async () => {
    const bytes = Buffer.from('png-bytes')
    const remote = createMediaClient(bytes, { size: bytes.byteLength, mtime: 100, ctime: 100 })

    const first = await openMedia(remote.client, 'k-1')
    expect(remote.methods).toEqual(['files.stat', 'files.readChunk', 'files.stat'])
    first.release()
    expect(revoked).toEqual([])

    remote.methods.length = 0
    const second = await openMedia(remote.client, 'k-1')
    expect(second.uri).toBe(first.uri)
    expect(remote.methods).toEqual(['files.stat'])

    // Stat change while `second` is still mounted defers revoking the old Blob URL until release.
    remote.setStat({ size: bytes.byteLength, mtime: 200, ctime: 200 })
    remote.methods.length = 0
    const third = await openMedia(remote.client, 'k-1')
    expect(third.uri).not.toBe(first.uri)
    expect(remote.methods).toEqual(['files.stat', 'files.readChunk', 'files.stat'])
    expect(revoked).toEqual([])
    second.release()
    expect(revoked).toEqual([first.uri])

    // Missing ctime never serves cached bytes.
    remote.setStat({ size: bytes.byteLength, mtime: 200 })
    remote.methods.length = 0
    const fourth = await openMedia(remote.client, 'k-1')
    expect(fourth.uri).not.toBe(third.uri)
    expect(remote.methods).toEqual(['files.stat', 'files.readChunk', 'files.stat'])
    third.release()
    fourth.release()
  })

  it('scopes entries per client and enforces entry and total byte caps with deferred revocation', () => {
    const clientA: MobileFilePreviewRpcSender = {
      sendRequest: async () => ({ id: 'a', ok: false, error: { code: 'x', message: 'x' } })
    }
    const clientB: MobileFilePreviewRpcSender = {
      sendRequest: async () => ({ id: 'b', ok: false, error: { code: 'x', message: 'x' } })
    }
    const half = 12 * 1024 * 1024
    const statHalf: MobileMediaStat = { size: half, mtime: 1, ctime: 1 }

    const a1 = rememberCachedMobileMediaUri(clientA, 'shared', statHalf, 'blob:a1')!
    expect(lookupCachedMobileMediaUri(clientB, 'shared', statHalf)).toBeNull()
    expect(
      rememberCachedMobileMediaUri(
        clientA,
        'too-big',
        { size: MOBILE_MEDIA_CACHE_MAX_ENTRY_BYTES + 1, mtime: 1, ctime: 1 },
        'blob:huge'
      )
    ).toBeNull()

    const a2 = rememberCachedMobileMediaUri(clientA, 'second', statHalf, 'blob:a2')!
    expect(half * 2).toBe(MOBILE_MEDIA_CACHE_MAX_BYTES)
    const a3 = rememberCachedMobileMediaUri(
      clientA,
      'third',
      { size: 1, mtime: 1, ctime: 1 },
      'blob:a3'
    )!
    // Oldest (`a1`) evicted, but revocation waits until `a1.release()`.
    expect(revoked).toEqual([])
    a1.release()
    expect(revoked).toEqual(['blob:a1'])
    a2.release()
    a3.release()
  })
})
