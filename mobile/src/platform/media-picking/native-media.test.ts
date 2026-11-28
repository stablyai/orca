import { describe, expect, it } from 'vitest'
import { mediaPickResultSchema } from '../../mobile-web-shell/bridge/native-capabilities/bridge-media-verbs'
import { MediaHandleRegistry } from '../../mobile-web-shell/native-capabilities/media-handle-registry'
import { createNativeMediaVerbServer, type NativeMediaDeps } from './native-media'

function cameraServer(granted: boolean) {
  const launched: string[] = []
  const discarded: string[] = []
  const registry = new MediaHandleRegistry({ now: () => 0, discard: (uri) => discarded.push(uri) })
  const deps: NativeMediaDeps = {
    registry,
    launchLibrary: async () => {
      launched.push('library')
      return { canceled: true }
    },
    launchFiles: async () => {
      launched.push('files')
      return { canceled: true }
    },
    requestCameraPermission: async () => granted,
    launchCamera: async () => {
      launched.push('camera')
      return {
        canceled: false,
        assets: [{ uri: 'file:///cache/shot.jpg', mimeType: 'image/jpeg', width: 4, height: 3 }]
      }
    },
    readClipboardImage: async () => null,
    stageBase64: () => 'file:///cache/clip.png',
    openFile: () => ({
      size: 2048,
      open: () => ({ offset: 0, readBytesSync: () => new Uint8Array(), close: () => {} })
    }),
    ownsStagedUri: (uri) => uri.startsWith('file:'),
    copyIntoCache: (uri) => uri,
    discard: (uri) => discarded.push(uri)
  }
  return { serve: createNativeMediaVerbServer(deps), launched, discarded, registry }
}

describe('native.media.camera', () => {
  it('refuses without the camera permission and never opens the camera', async () => {
    const { serve, launched, registry } = cameraServer(false)
    await expect(serve('native.media.camera', {})).rejects.toMatchObject({
      code: 'native_media_permission_denied'
    })
    expect(launched).toEqual([])
    expect(registry.liveCount()).toBe(0)
  })

  it('stages the one photo taken behind a handle, as a JPEG', async () => {
    const { serve, launched } = cameraServer(true)
    const reply = mediaPickResultSchema.parse(await serve('native.media.camera', {}))
    expect(launched).toEqual(['camera'])
    expect(reply.items).toEqual([
      expect.objectContaining({ mime: 'image/jpeg', byteLength: 2048, width: 4, height: 3 })
    ])
  })

  it('stays out of native.media.pick so older shells keep their strict source list', async () => {
    const { serve, launched } = cameraServer(true)
    await expect(
      serve('native.media.pick', { source: 'camera', multiple: false })
    ).rejects.toThrow()
    await expect(serve('native.media.camera', { multiple: true })).rejects.toThrow()
    expect(launched).toEqual([])
  })
})
