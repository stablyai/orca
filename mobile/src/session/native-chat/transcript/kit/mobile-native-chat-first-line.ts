import { firstMarkdownPlainLine } from '../../../../../../src/shared/markdown/markdown-plain-line'

const HEADING = /^\s*#{1,6}\s+/

/** A message's first line for a preview, as plain text: its first line of prose, else its first
 *  heading. Links, emphasis and code marks are dropped, so a preview never shows raw Markdown. */
export function mobileNativeChatFirstLine(text: string): string {
  return firstMarkdownPlainLine(text, { skipLine: HEADING }) || firstMarkdownPlainLine(text)
}
