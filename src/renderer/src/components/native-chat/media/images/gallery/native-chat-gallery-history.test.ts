import { expect, it } from 'vitest'
import {
  approveRemoteChatImageUrl,
  clearApprovedRemoteChatImageUrlsForTest
} from '../../../../../../../shared/native-chat/media/remote-chat-image-url'
import { collectGalleryHistory, type GalleryHistory } from './native-chat-gallery-history'

it('keeps remote consent scoped to the approved URL across offscreen attachments and Markdown', async () => {
  const history: GalleryHistory = {
    loaded: new Set(['message']),
    owner: { fileLinkContext: null, runtimeContext: null, isVisible: true },
    visuals: false,
    slots: [
      {
        kind: 'message',
        drawsMessage: true,
        folded: false,
        activeTurnIsWorking: false,
        trailingRun: false,
        turnKey: undefined,
        receipt: undefined,
        status: undefined,
        turnFolds: false,
        turnDiff: undefined,
        estimatedHeight: 100,
        message: {
          id: 'message',
          timestamp: null,
          source: 'transcript',
          role: 'assistant',
          blocks: [
            { type: 'image-ref', url: 'https://example.org/hidden.png' },
            { type: 'image-ref', url: 'https://example.org/shown.png' },
            {
              type: 'text',
              text: '![a](https://example.org/shown.png) ![b](https://example.org/hidden.png)'
            }
          ]
        }
      }
    ]
  }
  approveRemoteChatImageUrl('https://example.org/shown.png')
  try {
    const entries = await collectGalleryHistory(history, [], new AbortController().signal)
    expect(entries.map((entry) => entry.image.source)).toEqual([
      { kind: 'url', url: 'https://example.org/shown.png' },
      { kind: 'url', url: 'https://example.org/shown.png' }
    ])
  } finally {
    clearApprovedRemoteChatImageUrlsForTest()
  }
})
