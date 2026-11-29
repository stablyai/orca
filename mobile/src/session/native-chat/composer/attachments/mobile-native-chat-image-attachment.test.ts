import { beforeEach, describe, expect, it, vi } from 'vitest'
import { saveMobileClipboardImageAsTempFile } from '../../../../files/attachments/mobile-clipboard-image'
import type { PickedMobileImage } from '../../../../platform/media-picking/media-picker-contract'
import { MobileImageCountError } from '../../../../files/attachments/mobile-agent-image-fit'
import { uploadMobileNativeChatImages } from './mobile-native-chat-image-attachment'

vi.mock('../../../../files/attachments/mobile-clipboard-image', () => ({
  saveMobileClipboardImageAsTempFile: vi.fn()
}))

const save = vi.mocked(saveMobileClipboardImageAsTempFile)
const image = (base64: string) => ({ base64, uri: base64 })
function selection() {
  return {
    client: { sendRequest: vi.fn() },
    getConnectionId: async () => null,
    pickImages: () => [image('photo'), image('screenshot')],
    fitImages: async (picked: PickedMobileImage) =>
      picked.base64 === 'photo' ? [picked] : [image('top'), image('bottom')],
    onPhotoUploaded: vi.fn()
  }
}
beforeEach(() => {
  save.mockReset().mockImplementation(async (_client, data) => data)
})
describe('attaching complete photos to the draft', () => {
  it('keeps an earlier photo when a later screenshot fails halfway through', async () => {
    const options = selection()
    save.mockImplementation(async (_client, data) => {
      if (data === 'bottom') {
        throw new Error('upload failed')
      }
      return data
    })
    await expect(uploadMobileNativeChatImages('library', options)).rejects.toThrow('upload failed')
    expect(options.onPhotoUploaded.mock.calls).toEqual([[[{ path: 'photo', previewUri: 'photo' }]]])
  })

  it('publishes all the tiles of each photo together in source order', async () => {
    const options = selection()
    const uploaded = await uploadMobileNativeChatImages('library', options)
    expect(uploaded.map(({ path }) => path)).toEqual(['photo', 'top', 'bottom'])
    expect(options.onPhotoUploaded).toHaveBeenCalledTimes(2)
    expect(options.onPhotoUploaded).toHaveBeenLastCalledWith(uploaded.slice(1))
  })

  it('counts existing chips before uploading the next photo', async () => {
    const options = selection()
    let slots = 2
    options.onPhotoUploaded.mockImplementation((photos) => {
      slots -= photos.length
    })
    await expect(
      uploadMobileNativeChatImages('library', {
        ...options,
        remainingImageSlots: () => slots
      })
    ).rejects.toBeInstanceOf(MobileImageCountError)
    expect(save).toHaveBeenCalledTimes(1)
    expect(options.onPhotoUploaded).toHaveBeenCalledTimes(1)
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
    expect(options.onPhotoUploaded).not.toHaveBeenCalled()
  })
})
