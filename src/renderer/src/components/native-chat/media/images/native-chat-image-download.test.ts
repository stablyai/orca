import { expect, it } from 'vitest'
import { remoteImageSaveName } from './native-chat-image-download'

it('saves a remote image only under an image extension, whatever the name or Content-Type', () => {
  expect(remoteImageSaveName('Setup.exe', 'image/png')).toBe('Setup.exe.png')
  expect(remoteImageSaveName('photo', 'image/jpeg; charset=binary')).toBe('photo.jpg')
  expect(remoteImageSaveName('a.png', 'image/webp')).toBe('a.png')
  expect(remoteImageSaveName('a.png', 'application/octet-stream')).toBeNull()
  expect(remoteImageSaveName('Setup.exe', 'image/x-unknown')).toBeNull()
})
