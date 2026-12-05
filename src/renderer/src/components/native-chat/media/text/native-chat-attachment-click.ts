import type { MouseEvent } from 'react'
import type { CommentMarkdownLinkClickHandler } from '@/components/comment-markdown/comment-markdown-element-renderers'
import { createNativeChatFileHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { isChatAttachmentStorePath } from '../../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { isHtmlFilePath } from '../../../terminal-pane/links/files/local-html-file-destinations'

export type ChatAttachmentClickTarget = {
  path: string
  /** Live unsaved paste text; always opens in the preview, never as a file link. */
  text?: string
  onLinkClick: CommentMarkdownLinkClickHandler | undefined
  /** Opens this attachment in the preview dialog, or null when preview is unavailable. */
  openPreview: (() => void) | null
  /** Fallback for non-stored file paths when no link handler overrides them. */
  openFile?: (() => void) | null
}

/** Stored HTML files open as pages through the chat link handler when one is available. */
export function isChatAttachmentHtmlPage(
  path: string,
  onLinkClick: CommentMarkdownLinkClickHandler | undefined,
  text?: string
): boolean {
  return text === undefined && Boolean(onLinkClick) && isHtmlFilePath(path)
}

/** Shared click rule for chat attachment cards, composer pills, and item comment files. */
export function handleChatAttachmentClick(
  event: MouseEvent<HTMLElement>,
  { path, text, onLinkClick, openPreview, openFile }: ChatAttachmentClickTarget
): void {
  const modified = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
  const stored = text !== undefined || isChatAttachmentStorePath(path)
  const asPage = isChatAttachmentHtmlPage(path, onLinkClick, text)
  if (stored) {
    if (openPreview && !asPage && !modified) {
      openPreview()
      return
    }
    if (onLinkClick && text === undefined) {
      onLinkClick(event, createNativeChatFileHref(path, 'literal'))
      return
    }
    openPreview?.()
    return
  }
  if (asPage && onLinkClick) {
    onLinkClick(event, createNativeChatFileHref(path, 'literal'))
    return
  }
  if (openFile) {
    openFile()
    return
  }
  if (onLinkClick) {
    onLinkClick(event, createNativeChatFileHref(path, 'literal'))
  }
}
