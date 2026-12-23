import type { MouseEvent } from 'react'
import type { CommentMarkdownLinkClickHandler } from '@/components/comment-markdown/comment-markdown-element-renderers'
import { isTerminalLinkActionActivation } from '@/components/terminal-pane/links/gestures/terminal-link-activation'
import { useAppStore } from '@/store/index'
import { createNativeChatFileHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { isChatAttachmentStorePath } from '../../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { isHtmlFilePath } from '../../../terminal-pane/links/files/local-html-file-destinations'
import { nativeChatPlainLinkClickBehavior } from '../../links/actions/native-chat-link-click-behavior'

export type ChatAttachmentClickTarget = {
  path: string
  /** Live unsaved paste text; always opens in the preview, never as a file link. */
  text?: string
  /** Client-local staged file; always opens in the preview, never through a workspace link handler. */
  previewOnly?: boolean
  onLinkClick: CommentMarkdownLinkClickHandler | undefined
  /** Preview dialog fallback for when the link handler can't open the file, or null when unavailable. */
  openPreview: (() => void) | null
  /** Explicit opener for non-stored file paths (chat cards and composer pills). */
  openFile?: (() => void) | null
}

function linkHandlerHandlesEvent(
  event: Pick<MouseEvent, 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'button'>,
  onLinkClick: CommentMarkdownLinkClickHandler | undefined
): onLinkClick is CommentMarkdownLinkClickHandler {
  if (!onLinkClick) {
    return false
  }
  // When plain link clicks are disabled ("none"), a plain click would be a no-op; let preview handle it.
  if (
    isTerminalLinkActionActivation(event) &&
    nativeChatPlainLinkClickBehavior(useAppStore.getState().settings) === 'none'
  ) {
    return false
  }
  return true
}

/** Stored HTML files open as pages through the chat link handler when one can act on the click. */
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
  { path, text, previewOnly, onLinkClick, openPreview, openFile }: ChatAttachmentClickTarget
): void {
  const stored = text !== undefined || previewOnly === true || isChatAttachmentStorePath(path)
  if (stored) {
    // Stored files open like any chat file link (editor tab); the preview is only for unsaved pastes, staged files, and surfaces without links.
    if (text === undefined && !previewOnly && linkHandlerHandlesEvent(event, onLinkClick)) {
      onLinkClick(event, createNativeChatFileHref(path, 'literal'))
      return
    }
    openPreview?.()
    return
  }
  // Files outside the attachment store keep their explicit opener (direct Orca browser / editor).
  if (openFile) {
    openFile()
    return
  }
  if (onLinkClick) {
    onLinkClick(event, createNativeChatFileHref(path, 'literal'))
  }
}
