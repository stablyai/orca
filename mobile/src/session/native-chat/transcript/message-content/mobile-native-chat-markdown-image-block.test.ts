import { expect, it } from 'vitest'
import { mobileNativeChatMarkdownImageBlock } from './mobile-native-chat-markdown-image-block'

// A local SVG draws in a chat reply as a raster file does; a web SVG stays a link.
it('draws local SVG files and keeps web SVG links', () => {
  expect(mobileNativeChatMarkdownImageBlock('/tmp/diagram.svg', 'Diagram')).toEqual({
    type: 'image-ref',
    path: '/tmp/diagram.svg',
    alt: 'Diagram'
  })
  expect(mobileNativeChatMarkdownImageBlock('C:\\work\\diagram.SVG', '')).toEqual({
    type: 'image-ref',
    path: 'C:\\work\\diagram.SVG'
  })
  expect(mobileNativeChatMarkdownImageBlock('/tmp/photo.png', '')).toEqual({
    type: 'image-ref',
    path: '/tmp/photo.png'
  })
  expect(mobileNativeChatMarkdownImageBlock('https://example.com/diagram.svg', '')).toBeNull()
  expect(mobileNativeChatMarkdownImageBlock('https://example.com/photo.png', '')).toEqual({
    type: 'image-ref',
    url: 'https://example.com/photo.png'
  })
  expect(mobileNativeChatMarkdownImageBlock('data:image/svg+xml;base64,PHN2Zy8+', '')).toBeNull()
  expect(mobileNativeChatMarkdownImageBlock('data:image/png;base64,AAAA', '')).toEqual({
    type: 'image-ref',
    url: 'data:image/png;base64,AAAA'
  })
  expect(mobileNativeChatMarkdownImageBlock('relative/diagram.svg', '')).toBeNull()
  expect(mobileNativeChatMarkdownImageBlock('/tmp/notes.txt', '')).toBeNull()
})
