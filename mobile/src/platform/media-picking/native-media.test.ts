import { describe, expect, it, vi } from 'vitest'
import { CLIPBOARD_IMAGE_MAX_SOURCE_BYTES } from '../../../../src/shared/clipboard/clipboard-image'
import {
  BRIDGE_MEDIA_MAX_LIVE_HANDLES,
  mediaNameResultSchema,
  mediaPickResultSchema,
  mediaSkippedResultSchema,
  shareTakeResultSchema
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-media-verbs'
import { BridgeNativeVerbRefusedError } from '../../mobile-web-shell/host-bridge/bridge-host-errors'
import { MediaHandleRegistry } from '../../mobile-web-shell/native-capabilities/media-handle-registry'

vi.mock('expo-file-system', () => ({ FileMode: { ReadOnly: 'r' } }))

import { createNativeMediaVerbServer } from './native-media'

function fakeFile(size: number) {
  return {
    size,
    open: () => ({
      offset: 0,
      readBytes: async () => new Uint8Array(0),
      close: () => {}
    })
  }
}

describe('createNativeMediaVerbServer', () => {
  it('stages valid items in a mixed multi-select, discards only owned failures, and keeps provider URIs untouched', async () => {
    const discarded: string[] = []
    const registry = new MediaHandleRegistry({
      now: () => 1_000,
      discard: (uri) => discarded.push(uri)
    })
    const server = createNativeMediaVerbServer({
      registry,
      launchLibrary: async () => ({
        canceled: false,
        assets: [
          { uri: 'file:///good-1.jpg', mimeType: 'image/jpeg' },
          { uri: 'file:///too-large.jpg', mimeType: 'image/jpeg' },
          { uri: 'content://provider/unreadable.jpg', mimeType: 'image/jpeg' },
          { uri: 'file:///good-2.jpg', mimeType: 'image/jpeg' }
        ]
      }),
      launchFiles: async () => ({ canceled: true, assets: [] }),
      readClipboardImage: async () => null,
      stageBase64: () => 'file:///clip.png',
      openFile: (uri) => {
        if (uri === 'file:///too-large.jpg') {
          return fakeFile(CLIPBOARD_IMAGE_MAX_SOURCE_BYTES + 1)
        }
        if (uri === 'content://provider/unreadable.jpg') {
          return fakeFile(0)
        }
        return fakeFile(uri === 'file:///good-1.jpg' ? 512 : 1024)
      },
      ownsStagedUri: (uri) => uri.startsWith('file:'),
      copyIntoCache: (uri) => uri,
      discard: (uri) => discarded.push(uri),
      reportsSkipped: () => true,
      takeShare: () => null
    })

    const result = mediaPickResultSchema.parse(
      await server('native.media.pick', {
        source: 'library',
        multiple: true
      })
    )

    expect(result.items.map((item) => item.byteLength)).toEqual([512, 1024])
    expect(discarded).toEqual(['file:///too-large.jpg'])
    expect(mediaSkippedResultSchema.parse(await server('native.media.skipped', {}))).toEqual({
      count: 2,
      reason: 'native_media_too_large'
    })
    expect(mediaSkippedResultSchema.parse(await server('native.media.skipped', {}))).toEqual({
      count: 0,
      reason: null
    })
  })

  it('still rejects with native_media_too_large when every picked item exceeds the staging ceiling', async () => {
    const discarded: string[] = []
    const registry = new MediaHandleRegistry({
      now: () => 1_000,
      discard: (uri) => discarded.push(uri)
    })
    const server = createNativeMediaVerbServer({
      registry,
      launchLibrary: async () => ({
        canceled: false,
        assets: [
          { uri: 'file:///huge-1.jpg', mimeType: 'image/jpeg' },
          { uri: 'file:///huge-2.jpg', mimeType: 'image/jpeg' }
        ]
      }),
      launchFiles: async () => ({ canceled: true, assets: [] }),
      readClipboardImage: async () => null,
      stageBase64: () => 'file:///clip.png',
      openFile: () => fakeFile(CLIPBOARD_IMAGE_MAX_SOURCE_BYTES + 1),
      ownsStagedUri: (uri) => uri.startsWith('file:'),
      copyIntoCache: (uri) => uri,
      discard: (uri) => discarded.push(uri),
      reportsSkipped: () => true,
      takeShare: () => null
    })

    let thrown: unknown = null
    try {
      await server('native.media.pick', { source: 'library', multiple: true })
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(BridgeNativeVerbRefusedError)
    if (thrown instanceof BridgeNativeVerbRefusedError) {
      expect(thrown.code).toBe('native_media_too_large')
    }
    expect(discarded).toEqual(['file:///huge-1.jpg', 'file:///huge-2.jpg'])
    expect(mediaSkippedResultSchema.parse(await server('native.media.skipped', {}))).toEqual({
      count: 0,
      reason: null
    })
  })

  it('rejects a mixed multi-select atomically and discards owned files when the page lacks native.media.skipped', async () => {
    const discarded: string[] = []
    const registry = new MediaHandleRegistry({
      now: () => 1_000,
      discard: (uri) => discarded.push(uri)
    })
    const server = createNativeMediaVerbServer({
      registry,
      launchLibrary: async () => ({
        canceled: false,
        assets: [
          { uri: 'file:///good-1.jpg', mimeType: 'image/jpeg' },
          { uri: 'file:///too-large.jpg', mimeType: 'image/jpeg' },
          { uri: 'file:///good-2.jpg', mimeType: 'image/jpeg' }
        ]
      }),
      launchFiles: async () => ({ canceled: true, assets: [] }),
      readClipboardImage: async () => null,
      stageBase64: () => 'file:///clip.png',
      openFile: (uri) =>
        fakeFile(uri === 'file:///too-large.jpg' ? CLIPBOARD_IMAGE_MAX_SOURCE_BYTES + 1 : 512),
      ownsStagedUri: (uri) => uri.startsWith('file:'),
      copyIntoCache: (uri) => uri,
      discard: (uri) => discarded.push(uri),
      reportsSkipped: () => false,
      takeShare: () => null
    })

    let thrown: unknown = null
    try {
      await server('native.media.pick', { source: 'library', multiple: true })
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(BridgeNativeVerbRefusedError)
    if (thrown instanceof BridgeNativeVerbRefusedError) {
      expect(thrown.code).toBe('native_media_too_large')
    }
    expect(discarded).toEqual(['file:///too-large.jpg', 'file:///good-1.jpg', 'file:///good-2.jpg'])
  })

  it('caps a long picked name without splitting an emoji, keeping its extension', async () => {
    const registry = new MediaHandleRegistry({ now: () => 1_000, discard: () => {} })
    const server = createNativeMediaVerbServer({
      registry,
      launchLibrary: async () => ({
        canceled: false,
        assets: [
          {
            uri: 'file:///long.jpg',
            mimeType: 'image/jpeg',
            fileName: `${'n'.repeat(250)}\u{1F600}${'m'.repeat(10)}.jpg`
          }
        ]
      }),
      launchFiles: async () => ({ canceled: true, assets: [] }),
      readClipboardImage: async () => null,
      stageBase64: () => 'file:///clip.png',
      openFile: () => fakeFile(512),
      ownsStagedUri: (uri) => uri.startsWith('file:'),
      copyIntoCache: (uri) => uri,
      discard: () => {},
      reportsSkipped: () => true,
      takeShare: () => null
    })

    const [item] = mediaPickResultSchema.parse(
      await server('native.media.pick', { source: 'library', multiple: false })
    ).items
    expect(item).toBeDefined()
    const { name } = mediaNameResultSchema.parse(
      await server('native.media.name', { handle: item?.handle })
    )
    expect(name).toBe(`${'n'.repeat(250)}.jpg`)
  })
})

describe('taking a share', () => {
  type SharedFile = { uri: string; mimeType: string; name: string }

  function shareServer(
    share: { text: string; files: SharedFile[] },
    sizeOf: (uri: string) => number,
    registry = new MediaHandleRegistry({ now: () => 1_000, discard: () => {} }),
    discard: (uri: string) => void = () => {}
  ) {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    return createNativeMediaVerbServer({
      registry,
      launchLibrary: async () => ({ canceled: true }),
      launchFiles: async () => ({ canceled: true }),
      readClipboardImage: async () => null,
      stageBase64: () => 'file:///clip.png',
      openFile: (uri) => fakeFile(sizeOf(uri)),
      ownsStagedUri: (uri) => uri.startsWith('file:'),
      copyIntoCache: (uri) => uri,
      discard,
      reportsSkipped: () => true,
      takeShare: () => share
    })
  }

  it('keeps the whole share when a sender adds parameters to a mime or sends junk', async () => {
    const server = shareServer(
      {
        text: 'cite?',
        files: [
          { uri: 'file:///gone.pdf', mimeType: 'application/pdf', name: 'gone.pdf' },
          { uri: 'file:///a.pdf', mimeType: 'application/pdf; charset=binary', name: 'a.pdf' },
          { uri: 'file:///b', mimeType: 'not a mime', name: 'b' }
        ]
      },
      (uri) => (uri === 'file:///gone.pdf' ? 0 : 5)
    )

    const { share } = shareTakeResultSchema.parse(await server('native.share.take', {}))
    expect(share?.text).toBe('cite?')
    expect(share?.items.map((item) => item.mime)).toEqual([
      'application/pdf',
      'application/octet-stream'
    ])
    expect(share?.skipped).toBe(1)
  })

  it("gives a failed file's handle to a later one and counts what did not fit", async () => {
    const files = Array.from({ length: BRIDGE_MEDIA_MAX_LIVE_HANDLES + 2 }, (_, index) => ({
      uri: `file:///photo-${index}.jpg`,
      mimeType: 'image/jpeg',
      name: `photo-${index}.jpg`
    }))
    const server = shareServer({ text: '', files }, (uri) =>
      uri === 'file:///photo-0.jpg' ? CLIPBOARD_IMAGE_MAX_SOURCE_BYTES + 1 : 3
    )

    const { share } = shareTakeResultSchema.parse(await server('native.share.take', {}))
    expect(share?.items).toHaveLength(BRIDGE_MEDIA_MAX_LIVE_HANDLES)
    expect(share?.skipped).toBe(2)
  })

  // Staging awaits, so the page can end or pick other files before the share's handles are made.
  it('keeps the text when another pick takes the handles, and leaves nothing behind once the page ends', async () => {
    const files = [{ uri: 'file:///a.jpg', mimeType: 'image/jpeg', name: 'a.jpg' }]
    for (const pageEnds of [false, true]) {
      const discarded: string[] = []
      const registry = new MediaHandleRegistry({ now: () => 1_000, discard: () => {} })
      const server = shareServer(
        { text: 'look', files },
        () => 3,
        registry,
        (uri) => discarded.push(uri)
      )
      const taking = server('native.share.take', {})
      if (pageEnds) {
        registry.releaseAll()
      } else {
        registry.mint(
          Array.from({ length: BRIDGE_MEDIA_MAX_LIVE_HANDLES }, (_, index) => ({
            uri: `file:///other-${index}`,
            mime: 'image/png',
            byteLength: 1
          }))
        )
      }
      const { share } = shareTakeResultSchema.parse(await taking)
      expect(share).toEqual(pageEnds ? null : { text: 'look', items: [], skipped: 1 })
      expect(discarded).toEqual(['file:///a.jpg'])
      expect(registry.liveCount()).toBe(pageEnds ? 0 : BRIDGE_MEDIA_MAX_LIVE_HANDLES)
    }
  })
})
