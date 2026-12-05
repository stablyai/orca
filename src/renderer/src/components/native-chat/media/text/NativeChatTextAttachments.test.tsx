// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { CommentMarkdownLinkClickHandler } from '@/components/comment-markdown/comment-markdown-element-renderers'
import { createNativeChatFileHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { NativeChatLinkClickContext } from '../../links/actions/native-chat-link-click-context'
import {
  NativeChatAttachmentOpener,
  NativeChatTextAttachments,
  type NativeChatAttachmentOpen
} from './NativeChatTextAttachments'

const STORE = '/Users/u/Library/Application Support/orca/agent-session-attachments'
const stored = (name: string): string => `${STORE}/0b0f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d/${name}`

afterEach(cleanup)

function makeOpener(): NativeChatAttachmentOpen {
  return { canOpen: () => true, open: vi.fn() }
}

function renderChatAttachments(
  paths: string[],
  onLinkClick: CommentMarkdownLinkClickHandler | undefined,
  opener: NativeChatAttachmentOpen = makeOpener()
): NativeChatAttachmentOpen {
  const content = paths.map((path) => `@"${path}"`).join(' ')
  render(
    <NativeChatAttachmentOpener.Provider value={opener}>
      <NativeChatLinkClickContext value={onLinkClick}>
        <NativeChatTextAttachments content={content} structured renderText={() => null} />
      </NativeChatLinkClickContext>
    </NativeChatAttachmentOpener.Provider>
  )
  return opener
}

it.each(['compare.html', 'page.HTM'])(
  'opens a stored %s chat card as a page through the link handler instead of preview',
  (name) => {
    const onLinkClick = vi.fn<CommentMarkdownLinkClickHandler>()
    const opener = renderChatAttachments([stored(name)], onLinkClick)
    fireEvent.click(screen.getByText(name))
    expect(opener.open).not.toHaveBeenCalled()
    expect(onLinkClick).toHaveBeenCalledTimes(1)
    expect(onLinkClick.mock.calls[0][1]).toBe(createNativeChatFileHref(stored(name), 'literal'))
  }
)

it('keeps opening stored .txt chat cards in the preview', () => {
  const onLinkClick = vi.fn<CommentMarkdownLinkClickHandler>()
  const opener = renderChatAttachments([stored('notes.txt'), stored('compare.html')], onLinkClick)
  fireEvent.click(screen.getByText('notes.txt'))
  expect(opener.open).toHaveBeenCalledWith(stored('notes.txt'))
  expect(onLinkClick).not.toHaveBeenCalled()
})

it('falls back to the preview for a stored HTML chat card when no link handler exists', () => {
  const opener = renderChatAttachments([stored('compare.html')], undefined)
  fireEvent.click(screen.getByText('compare.html'))
  expect(opener.open).toHaveBeenCalledWith(stored('compare.html'))
})
