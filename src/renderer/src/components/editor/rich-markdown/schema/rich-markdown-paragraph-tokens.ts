/** Inline token lists of paragraphs, so an inline tokenizer can tell them from headings, list items and cells. */
export const paragraphInlineTokens = new WeakSet<readonly object[]>()
