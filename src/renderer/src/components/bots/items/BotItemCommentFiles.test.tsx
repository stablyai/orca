// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { CommentMarkdownLinkClickHandler } from '@/components/comment-markdown/comment-markdown-element-renderers'
import { createNativeChatFileHref } from '../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { NativeChatLinkClickContext } from '../../native-chat/links/actions/native-chat-link-click-context'
import {
  NativeChatAttachmentOpener,
  type NativeChatAttachmentOpen
} from '../../native-chat/media/text/NativeChatTextAttachments'
import { BotItemCommentFiles } from './BotItemCommentFiles'

const STORE = '/Users/u/Library/Application Support/orca/agent-session-attachments'
const stored = (name: string): string => `${STORE}/0b0f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d/${name}`

afterEach(cleanup)

function makeOpener(): NativeChatAttachmentOpen {
  return { canOpen: () => true, open: vi.fn() }
}

function renderFiles(
  paths: string[],
  onLinkClick: CommentMarkdownLinkClickHandler | undefined,
  opener: NativeChatAttachmentOpen = makeOpener()
): NativeChatAttachmentOpen {
  render(
    <NativeChatAttachmentOpener.Provider value={opener}>
      <NativeChatLinkClickContext value={onLinkClick}>
        <BotItemCommentFiles paths={paths} />
      </NativeChatLinkClickContext>
    </NativeChatAttachmentOpener.Provider>
  )
  return opener
}

it.each(['usage-status-label-1220.html', 'page.HTM'])(
  'opens a stored %s as a page through the link handler, not as source in the preview',
  (name) => {
    const onLinkClick = vi.fn<CommentMarkdownLinkClickHandler>()
    const opener = renderFiles([stored(name)], onLinkClick)
    fireEvent.click(screen.getByText(name))
    expect(opener.open).not.toHaveBeenCalled()
    expect(onLinkClick).toHaveBeenCalledTimes(1)
    expect(onLinkClick.mock.calls[0][1]).toBe(createNativeChatFileHref(stored(name), 'literal'))
  }
)

it('keeps opening other stored text files in the preview', () => {
  const onLinkClick = vi.fn<CommentMarkdownLinkClickHandler>()
  const opener = renderFiles([stored('notes.txt'), stored('page.html')], onLinkClick)
  fireEvent.click(screen.getByText('notes.txt'))
  expect(opener.open).toHaveBeenCalledWith(stored('notes.txt'))
  expect(onLinkClick).not.toHaveBeenCalled()
})

it('still shows a stored HTML file in the preview where links cannot open', () => {
  const opener = renderFiles([stored('page.html')], undefined)
  fireEvent.click(screen.getByText('page.html'))
  expect(opener.open).toHaveBeenCalledWith(stored('page.html'))
})
