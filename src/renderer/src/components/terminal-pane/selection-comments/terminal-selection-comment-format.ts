import type { TerminalSelectionComment } from './terminal-selection-comment-model'

type FormatTerminalSelectionCommentsOptions = {
  /** Optional prompt text to place before the formatted quote/comment pairs. */
  existingPromptText?: string
  /** True when the terminal's agent prompt already contains typed text before the cursor. */
  appendToExistingPrompt?: boolean
}

function formatBlockquote(quote: string): string {
  return quote
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => (line.length > 0 ? `> ${line}` : '>'))
    .join('\n')
}

/** Formats pending terminal selection comments as one message with each comment directly under its quote. */
export function formatTerminalSelectionComments(
  comments: readonly Pick<TerminalSelectionComment, 'quote' | 'comment'>[],
  options?: FormatTerminalSelectionCommentsOptions
): string {
  if (comments.length === 0) {
    return ''
  }
  const formattedPairs = comments
    .map(({ quote, comment }) => {
      const normalizedQuote = quote.replace(/\r\n?/g, '\n').replace(/\s+$/, '')
      const normalizedComment = comment.replace(/\r\n?/g, '\n').trim()
      if (!normalizedQuote || !normalizedComment) {
        return ''
      }
      return `${formatBlockquote(normalizedQuote)}\n${normalizedComment}`
    })
    .filter((block) => block.length > 0)

  if (formattedPairs.length === 0) {
    return ''
  }

  const body = formattedPairs.join('\n\n')
  const trimmedPrompt = options?.existingPromptText?.replace(/\r\n?/g, '\n').trim()
  if (trimmedPrompt) {
    return `${trimmedPrompt}\n\n${body}`
  }
  if (options?.appendToExistingPrompt) {
    return `\n\n${body}`
  }
  return body
}
