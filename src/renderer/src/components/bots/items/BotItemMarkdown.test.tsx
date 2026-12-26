// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { NativeChatLinkClickContext } from '../../native-chat/links/actions/native-chat-link-click-context'
import { NativeChatMarkdownImageOwnerContext } from '../../native-chat/media/images/native-chat-markdown-image-owner'
import { LOCAL_STAGED_IMAGE_CONTEXT } from '../../native-chat/media/images/transcript-image-source'
import { BotItemCommentImages } from './BotItemCommentImages'
import { BotItemMarkdown } from './BotItemMarkdown'

const imageOwner = {
  fileLinkContext: null,
  runtimeContext: LOCAL_STAGED_IMAGE_CONTEXT,
  isVisible: true
}

vi.mock('../../native-chat/media/images/NativeChatImageTile', () => ({
  NativeChatImageTile: ({ onOpen }: { onOpen: () => void }) => (
    <button type="button" onClick={onOpen}>
      View attachment
    </button>
  )
}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it.each(['inline', 'compact'] as const)('embeds GitHub attachment videos in %s mode', (mode) => {
  const text = 'https://github.com/user-attachments/assets/00000000-0000-0000-0000-000000000000'
  const { container } = render(<BotItemMarkdown text={text} commentImages={mode} />)
  expect(container.querySelector('video')?.getAttribute('src')).toBe(text)
})

it.each(['inline', 'compact'] as const)(
  'keeps a linked image label actionable in %s mode',
  (mode) => {
    const href = 'https://example.invalid/details'
    render(<BotItemMarkdown text={`[![Preview](missing.png)](${href})`} commentImages={mode} />)
    const link = screen.getByRole('link', { name: 'Preview' })
    expect(link.getAttribute('href')).toBe(href)
  }
)

it('routes middle-click on an attached image with a file destination to the link handler', () => {
  const onLinkClick = vi.fn()
  const text = '[![Preview](preview.png)](./report.md)'
  render(
    <NativeChatLinkClickContext.Provider value={onLinkClick}>
      <BotItemCommentImages
        images={[{ name: 'preview.png', path: '/attachments/preview.png', bytes: 1 }]}
        inlineText={text}
        renderBody={() => <BotItemMarkdown text={text} commentImages="inline" />}
      />
    </NativeChatLinkClickContext.Provider>
  )
  const attachment = screen.getByRole('button', { name: 'View attachment' })
  fireEvent(attachment, new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }))
  expect(onLinkClick).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ button: 1 }),
    './report.md'
  )
})

it('opens the enclosing web link on middle-click and the attachment viewer on left-click', () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  const href = 'https://example.invalid/details'
  const text = `[![Preview](preview.png)](${href})`
  render(
    <NativeChatMarkdownImageOwnerContext.Provider value={imageOwner}>
      <BotItemCommentImages
        images={[{ name: 'preview.png', path: '/attachments/preview.png', bytes: 1 }]}
        inlineText={text}
        renderBody={() => <BotItemMarkdown text={text} commentImages="inline" />}
      />
    </NativeChatMarkdownImageOwnerContext.Provider>
  )
  const attachment = screen.getByRole('button', { name: 'View attachment' })
  fireEvent(attachment, new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }))
  expect(open).toHaveBeenCalledExactlyOnceWith(href, '_blank', 'noopener,noreferrer')
  expect(screen.queryByRole('dialog')).toBeNull()

  fireEvent.click(attachment, { button: 0 })
  expect(screen.getByRole('dialog')).toBeTruthy()
  expect(open).toHaveBeenCalledTimes(1)
})
