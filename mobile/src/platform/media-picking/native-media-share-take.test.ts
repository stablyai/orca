import { describe, expect, it } from 'vitest'
import { MediaHandleRegistry } from '../../mobile-web-shell/native-capabilities/media-handle-registry'
import {
  aimIncomingShare,
  incomingShareFor,
  offerIncomingShare,
  takeIncomingShare
} from '../../share/incoming-share'
import { createNativeMediaVerbServer, type NativeMediaDeps } from './native-media'

const unused = (): never => {
  throw new Error('not reached by native.share.take')
}

describe('native.share.take', () => {
  it('leaves a share with a file over the staging ceiling pending, its files on disk', async () => {
    const screen = '/h/mac/session/bot%3Aronin'
    const sizes = new Map([
      ['file:///Caches/incoming-share/1-0/notes.pdf', 4096],
      ['file:///Caches/incoming-share/1-1/clip.mov', 40 * 1024 * 1024]
    ])
    const deleted: string[] = []
    const deps: NativeMediaDeps = {
      registry: new MediaHandleRegistry({ now: () => 0, discard: (uri) => deleted.push(uri) }),
      launchLibrary: unused,
      launchFiles: unused,
      readClipboardImage: unused,
      stageBase64: unused,
      openFile: (uri) => ({ size: sizes.get(uri) ?? 0, open: unused }),
      ownsStagedUri: (uri) => uri.startsWith('file:'),
      copyIntoCache: unused,
      discard: (uri) => deleted.push(uri),
      incomingShare: {
        peek: () => {
          const share = incomingShareFor(screen)
          return share === null ? null : { text: share.text, assets: share.files }
        },
        take: () => {
          takeIncomingShare()
        }
      }
    }
    offerIncomingShare({
      text: '',
      files: [...sizes].map(([uri, size]) => ({
        uri,
        mimeType: 'application/octet-stream',
        name: uri.split('/').at(-1) ?? '',
        size
      }))
    })
    aimIncomingShare(screen)

    await expect(createNativeMediaVerbServer(deps)('native.share.take', {})).rejects.toMatchObject({
      code: 'native_media_too_large'
    })
    expect(incomingShareFor(screen)?.files).toHaveLength(2)
    expect(deleted).toEqual([])
    takeIncomingShare()
  })
})
