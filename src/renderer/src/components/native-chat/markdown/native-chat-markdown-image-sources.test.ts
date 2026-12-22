import { expect, it } from 'vitest'
import { nativeChatMarkdownImageSources } from './native-chat-markdown-image-sources'

it('leaves audio and video players out of the image gallery', () => {
  expect(
    nativeChatMarkdownImageSources({
      id: 'm1',
      role: 'assistant',
      timestamp: null,
      source: 'transcript',
      blocks: [{ type: 'text', text: '![shot](/w/shot.png) ![clip](/w/clip.mp4)' }]
    })
  ).toEqual(['/w/shot.png'])
})
