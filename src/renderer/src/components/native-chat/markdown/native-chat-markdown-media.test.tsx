// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { NativeChatMarkdown } from './NativeChatMarkdown'
import { nativeChatMarkdownImageSources } from './native-chat-markdown-image-sources'

afterEach(cleanup)

function playerCount(content: string): number {
  const view = render(
    <TooltipProvider>
      <NativeChatMarkdown content={content} variant="document" />
    </TooltipProvider>
  )
  const count = view.container.querySelectorAll('[data-native-chat-inline-media]').length
  view.unmount()
  return count
}

describe('audio and video a reply names', () => {
  it('draws one player per authored file, however often a paragraph links it', () => {
    expect(playerCount('[a](/w/a.mp4), [again](/w/a.mp4) and [b](file:///w/b.mp3)')).toBe(2)
    expect(playerCount('![clip](/w/a.mp4)')).toBe(1)
    expect(playerCount('- see [a][clip]\n\n[clip]: /w/a.webm')).toBe(1)
  })

  it('draws none for web addresses, network shares, code or bare paths', () => {
    expect(
      playerCount(
        '[a](https://example.com/a.mp4) [b](//nas/share/b.mp4) `[c](/w/c.mp4)` /w/d.mp4\n\n```\n[e](/w/e.mp4)\n```'
      )
    ).toBe(0)
  })

  it('leaves players out of the image gallery', () => {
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
})
