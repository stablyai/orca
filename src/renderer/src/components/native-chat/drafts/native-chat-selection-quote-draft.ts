import type { JSONContent } from '@tiptap/react'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from './native-chat-composer-draft-store'
import {
  appendPromptDocumentText,
  promptTextContent
} from '../composer/editor/native-chat-prompt-document-text'
import { serializePromptQuote } from '../composer/editor/serialize-native-chat-prompt-document'
import { appendNativeChatQuote } from '../../../../../shared/native-chat/input/quotes/native-chat-quote-selection'

function withQuoteAppended<Draft extends { text: string; document?: JSONContent }>(
  draft: Draft,
  quote: string
): Draft {
  const text = appendNativeChatQuote(draft.text, quote)
  const document = appendPromptDocumentText(
    draft.document ?? promptTextContent(draft.text),
    draft.text,
    text
  )
  if (!document?.content) {
    return { ...draft, text, document }
  }
  return {
    ...draft,
    text,
    document: {
      ...document,
      content: [
        ...document.content.slice(0, -quote.split('\n').length),
        { type: 'paragraph', content: [serializePromptQuote(quote.slice(0, -2))] },
        ...document.content.slice(-2)
      ]
    }
  }
}

/** Written like typed input, saved at once; the draft holds it while the chat is hidden. */
export function appendQuoteToChatDraft(scopeKey: string, quote: string): void {
  const next = withQuoteAppended(readNativeChatComposerDraft(scopeKey), quote)
  updateNativeChatComposerDraft(
    scopeKey,
    { text: next.text, document: next.document },
    'immediate',
    // Drafts not loaded yet: the same append over the saved draft once it loads.
    (loaded) => withQuoteAppended(loaded, quote)
  )
}
