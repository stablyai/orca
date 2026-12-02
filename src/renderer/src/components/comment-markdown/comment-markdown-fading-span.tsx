import type { ComponentProps, ElementType } from 'react'
import type { ExtraProps } from 'react-markdown'
import { CommentMarkdownWords } from './CommentMarkdownWords'

type SpanProps = ComponentProps<'span'> & ExtraProps

/** Words in the fade window animate; any other span keeps what an extension draws it as (a mention or story id chip). */
export function fadingSpan(extensionSpan: ElementType | undefined): ElementType {
  if (!extensionSpan) {
    return CommentMarkdownWords
  }
  const Extension = extensionSpan
  return function FadingSpan(props: SpanProps): React.ReactNode {
    return typeof props.node?.properties.dataFadeFrom === 'number' ? (
      <CommentMarkdownWords {...props} />
    ) : (
      <Extension {...props} />
    )
  }
}
