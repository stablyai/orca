import { createContext, useContext, type ReactNode } from 'react'
import type { Position } from 'unist'
import { useTranslate } from '@/i18n/use-translate'
import { CommentMarkdownBlockSourceContext } from '@/components/comment-markdown/comment-markdown-code-renderers'
import { NativeChatCopyButton } from '../messages/actions/NativeChatCopyButton'
import { nativeChatBlockquoteCopyText } from './native-chat-blockquote-copy-text'

// A nested quote copies with its outer one; two buttons would show on one hover.
const InsideNativeChatBlockquote = createContext(false)

/** Quotes are often drafts to send on, so they get their own copy target like code fences. */
export function NativeChatBlockquote({
  position,
  children
}: {
  position: Position | undefined
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const source = useContext(CommentMarkdownBlockSourceContext)
  const nested = useContext(InsideNativeChatBlockquote)
  const text = nested || source === null ? '' : nativeChatBlockquoteCopyText(source, position)
  if (!text) {
    return <>{children}</>
  }
  return (
    <InsideNativeChatBlockquote.Provider value>
      <div className="group/quote relative pe-7">
        {children}
        <div className="absolute end-0 top-0 opacity-100 transition-opacity can-hover:pointer-events-none can-hover:opacity-0 group-hover/quote:pointer-events-auto group-hover/quote:opacity-100 [[class~='group/quote']:has(:focus-visible)_&]:pointer-events-auto [[class~='group/quote']:has(:focus-visible)_&]:opacity-100">
          <NativeChatCopyButton
            text={text}
            label={t('components.native-chat.copyQuote', 'Copy quote')}
          />
        </div>
      </div>
    </InsideNativeChatBlockquote.Provider>
  )
}
