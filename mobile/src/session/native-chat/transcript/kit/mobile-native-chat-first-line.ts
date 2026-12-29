import { firstMarkdownPlainLine } from '../../../../../../src/shared/markdown/markdown-plain-line'
import { isQuietBotResult } from '../../../../../../src/shared/bot-quiet-result'

const HEADING = /^\s*#{1,6}\s+/

/** A message's first line for a preview, as plain text: its first line of prose, else its first
 *  heading. Links, emphasis and code marks are dropped, so a preview never shows raw Markdown; a bot's
 *  quiet marker reads as nothing, and a line that only leads into a list loses its colon. */
export function mobileNativeChatFirstLine(text: string): string {
  if (isQuietBotResult(text)) {
    return ''
  }
  const line = firstMarkdownPlainLine(text, { skipLine: HEADING }) || firstMarkdownPlainLine(text)
  return line.replace(/\s*:$/, '')
}
