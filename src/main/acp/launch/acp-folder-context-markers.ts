/** The line Orca puts at the top of a folder-context file it owns for `agentName`. */
export const header = (agentName: string): string =>
  `<!-- Orca writes this file for ${agentName} chats in this folder; edits are replaced. -->`

export const BLOCK_START = '<!-- orca:begin -->'
export const BLOCK_END = '<!-- orca:end -->'

export type MarkerLine = { kind: 'begin' | 'end'; index: number; end: number }

/** The orca markers that sit alone on a real line. JS multiline ^/$ also treat U+2028/U+2029 and
 *  a lone CR as line breaks, which editors do not show, so a marker counts only when surrounded
 *  by \n (or the string bounds). Lazy, so stacked-marker scans stay single-pass O(n). */
export function* markerLines(text: string): Generator<MarkerLine> {
  for (const mark of text.matchAll(/<!-- orca:(begin|end) -->\r?/g)) {
    if (mark[1] !== 'begin' && mark[1] !== 'end') {
      continue
    }
    const end = mark.index + mark[0].length
    const before = mark.index === 0 ? 10 : text.charCodeAt(mark.index - 1)
    const after = end >= text.length ? 10 : text.charCodeAt(end)
    if (before === 10 && (after === 10 || end === text.length)) {
      yield { kind: mark[1], index: mark.index, end }
    }
  }
}
