import { expect, it, vi } from 'vitest'
import { agentReadablePickedFile } from './mobile-agent-image-fit'

it('keeps HEIC and HEIF originals from Files even when the WebView can convert them to JPEG', async () => {
  // Without a working decoder, the fallback also returns the original and masks the data loss.
  vi.stubGlobal(
    'Image',
    class {
      naturalWidth = 1
      naturalHeight = 1
      async decode() {}
    }
  )
  vi.stubGlobal('document', {
    createElement: () => ({
      getContext: () => ({ fillRect() {}, drawImage() {} }),
      toDataURL: () => 'data:image/jpeg;base64,/9j/2Q=='
    })
  })

  try {
    // A TIFF directory with no next page exercises the same WebView conversion path.
    expect(
      await agentReadablePickedFile({
        name: 'scan.tiff',
        mime: 'image/tiff',
        byteLength: 14,
        base64: 'SUkqAAgAAAAAAAAAAAA='
      })
    ).toEqual({ name: 'scan.jpg', mime: 'image/jpeg', byteLength: 4, base64: '/9j/2Q==' })

    // ISO media file-type boxes with heic and mif1 brands.
    for (const file of [
      {
        name: 'IMG_1234.HEIC',
        mime: 'image/heic',
        byteLength: 20,
        base64: 'AAAAFGZ0eXBoZWljAAAAAG1pZjE='
      },
      {
        name: 'photo.heif',
        mime: 'image/heif',
        byteLength: 20,
        base64: 'AAAAFGZ0eXBtaWYxAAAAAG1pZjE='
      }
    ]) {
      expect(await agentReadablePickedFile({ ...file })).toEqual(file)
    }
  } finally {
    vi.unstubAllGlobals()
  }
})
