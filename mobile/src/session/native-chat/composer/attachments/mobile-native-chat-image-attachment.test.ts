import { beforeEach, describe, expect, it, vi } from 'vitest'
import { saveMobileClipboardImageAsTempFile } from '../../../../files/attachments/mobile-clipboard-image'
import type { PickedMobileImage } from '../../../../platform/media-picking/media-picker-contract'
import { MobileImageCountError } from '../../../../files/attachments/mobile-agent-image-fit'
import { AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT } from '../../../../../../src/shared/agent-session/agent-session-attachments'
import {
  uploadCachedNativeChatImage,
  uploadMobileNativeChatImages
} from './mobile-native-chat-image-attachment'

vi.mock('../../../../files/attachments/mobile-clipboard-image', () => ({
  saveMobileClipboardImageAsTempFile: vi.fn()
}))

const save = vi.mocked(saveMobileClipboardImageAsTempFile)
const image = (base64: string) => ({ base64, uri: base64 })
function selection() {
  const onImageUploaded = vi.fn<(image: { path: string; previewUri: string }) => void>()
  return {
    client: { sendRequest: vi.fn() },
    getConnectionId: async () => null,
    pickImages: () => [image('photo'), image('screenshot')],
    fitImages: async (picked: PickedMobileImage) =>
      picked.base64 === 'photo' ? [picked] : [image('top'), image('bottom')],
    onImageUploaded,
    uploaded: () => onImageUploaded.mock.calls.map(([uploaded]) => uploaded)
  }
}
beforeEach(() => {
  save.mockReset().mockImplementation(async (_client, data) => data)
})
describe('attaching complete photos to the draft', () => {
  it('keeps the tiles already uploaded when a later tile fails', async () => {
    const options = selection()
    save.mockImplementation(async (_client, data) => {
      if (data === 'bottom') {
        throw new Error('upload failed')
      }
      return data
    })
    await expect(uploadMobileNativeChatImages('library', options)).rejects.toThrow('upload failed')
    expect(options.uploaded()).toEqual([
      { path: 'photo', previewUri: 'photo' },
      { path: 'top', previewUri: 'top' }
    ])
  })

  it('publishes every tile in source order before the next photo starts', async () => {
    const options = selection()
    const uploaded = await uploadMobileNativeChatImages('library', options)
    expect(uploaded.map(({ path }) => path)).toEqual(['photo', 'top', 'bottom'])
    expect(options.uploaded()).toEqual(uploaded)
  })

  it('counts existing chips before uploading the next photo', async () => {
    const options = selection()
    let slots = 2
    options.onImageUploaded.mockImplementation(() => {
      slots -= 1
    })
    await expect(
      uploadMobileNativeChatImages('library', {
        ...options,
        remainingImageSlots: () => slots
      })
    ).rejects.toBeInstanceOf(MobileImageCountError)
    expect(save).toHaveBeenCalledTimes(1)
    expect(options.onImageUploaded).toHaveBeenCalledTimes(1)
  })

  it('rechecks the draft when another picker consumes the last slot during upload', async () => {
    const options = selection()
    let slots = 1
    save.mockImplementation(async () => {
      slots = 0
      return 'photo'
    })
    await expect(
      uploadMobileNativeChatImages('library', {
        ...options,
        remainingImageSlots: () => slots
      })
    ).rejects.toBeInstanceOf(MobileImageCountError)
    expect(options.onImageUploaded).not.toHaveBeenCalled()
  })

  it('spends buffered tiles against the limit when the caller publishes later', async () => {
    const options = selection()
    const draftImages = 19
    const picked: PickedMobileImage[] = [image('first-photo'), image('second-photo')]
    const published: string[] = []
    await expect(
      uploadMobileNativeChatImages('library', {
        ...options,
        pickImages: () => picked,
        fitImages: async (pickedImage) => [pickedImage],
        // The hook holds completed tiles until the whole selection lands, so only the draft is
        // visible here; a check that ignores `buffered` lets the second photo through to 21.
        remainingImageSlots: (buffered) =>
          AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT - draftImages - buffered,
        onImageUploaded: (uploadedImage) => {
          published.push(uploadedImage.path)
          return false
        }
      })
    ).rejects.toBeInstanceOf(MobileImageCountError)
    expect(published).toEqual(['first-photo'])
  })
})

describe('uploading an image kept on the phone', () => {
  const deps = (connected: () => boolean) => ({
    client: { sendRequest: vi.fn() },
    getConnectionId: async () => null,
    isConnected: connected,
    readCache: async () => ({ status: 'ok' as const, base64: 'QUJD' }),
    sleep: async () => {}
  })

  it('waits for the next connection when the upload fails because the link dropped', async () => {
    let connected = true
    save.mockImplementationOnce(async () => {
      connected = false
      throw new Error('socket closed')
    })
    expect(
      await uploadCachedNativeChatImage(
        'c',
        deps(() => connected)
      )
    ).toEqual({
      status: 'waiting'
    })
  })

  it('retries once while connected, then reports the failure for a tap to retry', async () => {
    save.mockRejectedValue(new Error('timeout'))
    expect(
      await uploadCachedNativeChatImage(
        'c',
        deps(() => true)
      )
    ).toEqual({
      status: 'failed'
    })
    expect(save).toHaveBeenCalledTimes(2)
  })

  it('reports an evicted copy as missing and uploads none', async () => {
    const result = await uploadCachedNativeChatImage('c', {
      ...deps(() => true),
      readCache: async () => ({ status: 'missing' as const })
    })
    expect(result).toEqual({ status: 'missing' })
    expect(save).not.toHaveBeenCalled()
  })

  it('sends the bytes still in hand without reading the cache back', async () => {
    const readCache = vi.fn()
    expect(
      await uploadCachedNativeChatImage('c', { ...deps(() => true), readCache, base64: 'SGVsbG8=' })
    ).toEqual({ status: 'uploaded', path: 'SGVsbG8=' })
    expect(readCache).not.toHaveBeenCalled()
  })
})
