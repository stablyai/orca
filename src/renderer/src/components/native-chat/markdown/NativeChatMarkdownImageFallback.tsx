import { useContext } from 'react'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { NativeChatMarkdownImageLinkContext } from '../media/images/NativeChatMarkdownImage'

/** A Markdown image that must not load: its text, or a link to it when it is not in one already. */
export function NativeChatMarkdownImageFallback({
  src,
  alt,
  Anchor
}: {
  src?: string
  alt?: string
  Anchor: CommentMarkdownExtension['components']['a']
}): React.JSX.Element | null {
  const insideLink = useContext(NativeChatMarkdownImageLinkContext) !== undefined
  if (!src) {
    return alt ? <span>{alt}</span> : null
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
