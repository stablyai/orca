import { expect, it } from 'vitest'
import { selectPreferredAttachmentIds } from './discovery'
import { createMediaMarkdownResolver } from './images'

const NFC_CAFE = 'caf\u00e9.png'
const NFD_CAFE = 'cafe\u0301.png'

it.each([
  [NFC_CAFE, NFD_CAFE],
  [NFD_CAFE, NFC_CAFE]
])('pairs attachment %j with alt text %j instead of the next image', (filename, alt) => {
  const attachments = [
    { id: '1', filename: 'other.png', mimeType: 'image/png', size: 10 },
    { id: '2', filename, mimeType: 'image/png', size: 10 }
  ]
  const { preferredIds } = selectPreferredAttachmentIds({
    renderedHtmlIds: [],
    attachmentField: attachments,
    mediaAttrs: [{ id: 'media-1', alt }]
  })
  expect(preferredIds).toEqual(['2'])

  // Without preferred IDs the resolver has only the filename to pair by.
  const resolve = createMediaMarkdownResolver(
    attachments.map(({ size, ...image }) => ({
      ...image,
      byteSize: size,
      dataUrl: `data:${image.id}`
    }))
  )
  expect(resolve({ id: 'media-1', alt })).toBe(`![${filename}](data:2)`)
})
