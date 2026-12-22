import { useContext } from 'react'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { nativeChatMediaPath } from '../../../../../../shared/native-chat/media/native-chat-inline-media'
import { NativeChatMarkdownImageLinkContext } from './native-chat-markdown-image-link-context'

/** An image a chat does not draw, shown as a link to its source. */
export function NativeChatMarkdownImageFallback({
  src,
  alt,
  linkedPreview,
  Anchor
}: {
  src?: string
  alt?: string
  linkedPreview: boolean
  Anchor: CommentMarkdownExtension['components']['a']
}): React.JSX.Element | null {
  const insideLink = useContext(NativeChatMarkdownImageLinkContext) !== undefined
  if (!src) {
    return alt ? <span>{alt}</span> : null
  }
  // The link above a drawn file already names it.
  if (linkedPreview && nativeChatMediaPath(src)) {
    return null
  }
  const label = alt || src
  if (insideLink) {
    return <span>{label}</span>
  }
  return typeof Anchor === 'function' ? (
    <Anchor href={src}>{label}</Anchor>
  ) : (
    <a href={src}>{label}</a>
  )
}
