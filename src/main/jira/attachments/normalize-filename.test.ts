import { expect, it } from 'vitest'
import { selectPreferredAttachmentIds } from './discovery'
import { createMediaMarkdownResolver } from './images'

const NFC_CAFE = 'caf\u00e9.png'
const NFD_CAFE = 'cafe\u0301.png'

function toDownloadedImage(attachment: {
  id: string
  filename: string
  mimeType: string
  size: number
}) {
  const { size, ...image } = attachment
  return { ...image, byteSize: size, dataUrl: `data:${image.id}` }
}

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
  const resolve = createMediaMarkdownResolver(attachments.map(toDownloadedImage))
  expect(resolve({ id: 'media-1', alt })).toBe(`![${filename}](data:2)`)
})

it('gives NFC and NFD twins on one issue each their own exact spelling', () => {
  const attachments = [
    { id: '1', filename: NFC_CAFE, mimeType: 'image/png', size: 10 },
    { id: '2', filename: NFD_CAFE, mimeType: 'image/png', size: 10 }
  ]
  const { preferredIds } = selectPreferredAttachmentIds({
    renderedHtmlIds: [],
    attachmentField: attachments,
    mediaAttrs: [
      { id: 'media-1', alt: NFD_CAFE },
      { id: 'media-2', alt: NFC_CAFE }
    ]
  })
  expect(preferredIds).toEqual(['2', '1'])

  const resolve = createMediaMarkdownResolver(attachments.map(toDownloadedImage))
  expect(resolve({ id: 'media-1', alt: NFD_CAFE })).toBe(`![${NFD_CAFE}](data:2)`)
  expect(resolve({ id: 'media-2', alt: NFC_CAFE })).toBe(`![${NFC_CAFE}](data:1)`)
})
