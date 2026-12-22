import { expect, it } from 'vitest'
import { imageDownloadName, remoteImageSaveName } from './native-chat-image-download'

it('keeps an image extension in the title, otherwise appends the source image extension', () => {
  expect(imageDownloadName('a.jpg', { path: 'orca-paste-1.png' })).toBe('a.jpg')
  expect(imageDownloadName('Shot 2026.12.19', { path: 'C:\\shots\\x#1.png' })).toBe(
    'Shot 2026.12.19.png'
  )
  expect(imageDownloadName('photo', { url: 'https://example.invalid/p.webp?s=1#top' })).toBe(
    'photo.webp'
  )
  expect(imageDownloadName('clip', { url: 'data:image/jpeg;base64,AAAA' })).toBe('clip.jpg')
  expect(imageDownloadName('page', { url: 'https://example.invalid/render.php' })).toBe('page')
})

it('saves a remote image only under an image extension, whatever the name or Content-Type', () => {
  expect(remoteImageSaveName('Setup.exe', 'image/png')).toBe('Setup.exe.png')
  expect(remoteImageSaveName('photo', 'image/jpeg; charset=binary')).toBe('photo.jpg')
  expect(remoteImageSaveName('a.png', 'image/webp')).toBe('a.png')
  expect(remoteImageSaveName('a.png', 'application/octet-stream')).toBeNull()
  expect(remoteImageSaveName('Setup.exe', 'image/x-unknown')).toBeNull()
})
