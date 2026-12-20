const HEADING = /^\s*#{1,6}\s+/
const MARK = /^\s*(?:>\s*|[-*+]\s+)/

/** A message's first line for a preview: its first line of prose, else its first heading. */
export function mobileNativeChatFirstLine(text: string): string {
  const lines = text.split('\n').map((line) => line.trim())
  const prose = lines.find((line) => line && !HEADING.test(line))
  const first = prose ?? lines.find(Boolean) ?? ''
  return first.replace(HEADING, '').replace(MARK, '').trim()
}
