import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import type { DocumentCodeBlockRenderer } from '@/components/comment-markdown/comment-markdown-element-renderers'
import { useNativeChatVisualMarkdownExtension } from '../media/visuals/native-chat-visual-markdown-extension'
import { useNativeChatA2uiMarkdownExtension } from '../media/a2ui/native-chat-a2ui-markdown-extension'

/** A transcript row's per-message extensions, stable so streaming never remounts a mounted frame or surface. */
export function useExtensions(
  messageId: string | undefined,
  renderCodeBlock: DocumentCodeBlockRenderer | undefined
): {
  visualExtension: CommentMarkdownExtension | undefined
  a2uiExtension: CommentMarkdownExtension | undefined
} {
  const visualExtension = useNativeChatVisualMarkdownExtension(messageId)
  const a2uiExtension = useNativeChatA2uiMarkdownExtension(messageId, renderCodeBlock)
  return { visualExtension, a2uiExtension }
}
