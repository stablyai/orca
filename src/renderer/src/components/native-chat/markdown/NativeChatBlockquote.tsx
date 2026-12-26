import { createContext, useContext, type ReactNode } from 'react'
import type { Position } from 'unist'
import { useTranslate } from '@/i18n/use-translate'
import { CommentMarkdownBlockSourceContext } from '@/components/comment-markdown/comment-markdown-code-renderers'
import { NativeChatCopyButton } from '../messages/actions/NativeChatCopyButton'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { readGitHubCalloutKind } from '../../../../../shared/github/markdown/github-callouts'
import { nativeChatBlockquoteCopyText } from './native-chat-blockquote-copy-text'
import { isNativeChatInsightQuote } from './native-chat-insight-callout'
import {
  QUOTE_CONTAINER_COLUMN_PROPERTY,
  readQuoteContainerColumn,
  remarkNativeChatQuoteContainerColumn
} from './native-chat-blockquote-container-column'

// A nested quote copies with its outer one; two buttons would show on one hover.
const InsideNativeChatBlockquote = createContext(false)

/** Quotes are often drafts to send on, so they get their own copy target like code fences. */
export function NativeChatBlockquote({
  position,
  containerColumn,
  callout,
  children
}: {
  position: Position | undefined
  /** Where the quote's container starts its content, when the parse recorded it. */
  containerColumn: number | undefined
  /** A GitHub callout draws as a callout: no button, and quotes inside it stay nested. */
  callout: boolean
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const source = useContext(CommentMarkdownBlockSourceContext)
  const nested = useContext(InsideNativeChatBlockquote)
  const text =
    callout || nested || source === null
      ? ''
      : nativeChatBlockquoteCopyText(source, position, containerColumn)
  const content = (
    <InsideNativeChatBlockquote.Provider value={nested || callout || text !== ''}>
      {children}
    </InsideNativeChatBlockquote.Provider>
  )
  if (!text) {
    return content
  }
  return (
    <div className="group/quote relative pe-7">
      {content}
      <div className="absolute end-0 top-0 opacity-100 transition-opacity can-hover:pointer-events-none can-hover:opacity-0 group-hover/quote:pointer-events-auto group-hover/quote:opacity-100 [[class~='group/quote']:has(:focus-visible)_&]:pointer-events-auto [[class~='group/quote']:has(:focus-visible)_&]:opacity-100">
        <NativeChatCopyButton
          text={text}
          label={t('components.native-chat.copyQuote', 'Copy quote')}
        />
      </div>
    </div>
  )
}

/** Adds the quote copy button to an extension: the column plugin, its attribute and the wrapper. */
export function withNativeChatQuoteCopy(
  extension: CommentMarkdownExtension
): CommentMarkdownExtension {
  // Wraps the extension's own quote so insight callouts still draw.
  const Quote = extension.components.blockquote
  if (typeof Quote !== 'function') {
    return extension
  }
  const { sanitizeAttributes } = extension
  return {
    ...extension,
    remarkPlugins: [...extension.remarkPlugins, remarkNativeChatQuoteContainerColumn],
    sanitizeAttributes: {
      ...sanitizeAttributes,
      blockquote: [...(sanitizeAttributes.blockquote ?? []), QUOTE_CONTAINER_COLUMN_PROPERTY]
    },
    components: {
      ...extension.components,
      blockquote: (props) => (
        <NativeChatBlockquote
          position={props.node?.position}
          containerColumn={readQuoteContainerColumn(
            props.node?.properties[QUOTE_CONTAINER_COLUMN_PROPERTY]
          )}
          callout={
            readGitHubCalloutKind(props.node?.properties.dataCallout) !== null ||
            isNativeChatInsightQuote(props.node)
          }
        >
          <Quote {...props} />
        </NativeChatBlockquote>
      )
    }
  }
}
