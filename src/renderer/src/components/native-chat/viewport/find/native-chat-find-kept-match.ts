/** The active match by its transcript row and place in it: DOM nodes don't survive a remount, row keys do. */
export type KeptMatch = { query: string; rowKey: string; nth: number }

const ROW_KEY_SELECTOR = '[data-native-chat-row-key]'

function rowOf(match: Range): Element | null {
  const start = match.startContainer
  return (start instanceof Element ? start : start.parentElement)?.closest(ROW_KEY_SELECTOR) ?? null
}

export function keptMatchOf(
  matches: readonly Range[],
  index: number,
  query: string
): KeptMatch | null {
  const row = rowOf(matches[index])
  const rowKey = row?.getAttribute('data-native-chat-row-key')
  if (!row || !rowKey) {
    return null
  }
  let nth = 0
  for (let at = 0; at < index; at++) {
    if (rowOf(matches[at]) === row) {
      nth++
    }
  }
  return { query, rowKey, nth }
}

export function keptMatchIndex(matches: readonly Range[], kept: KeptMatch): number {
  let nth = 0
  for (const [index, match] of matches.entries()) {
    if (rowOf(match)?.getAttribute('data-native-chat-row-key') === kept.rowKey) {
      if (nth === kept.nth) {
        return index
      }
      nth++
    }
  }
  return -1
}

export type MatchAnchor = { node: Node; offset: number }
export function anchorOf(range: Range | undefined): MatchAnchor | null {
  return range ? { node: range.startContainer, offset: range.startOffset } : null
}

export function survivingMatchIndex(matches: readonly Range[], anchor: MatchAnchor): number {
  const exact = matches.findIndex(
    (match) => match.startContainer === anchor.node && match.startOffset === anchor.offset
  )
  if (exact !== -1) {
    return exact
  }
  const point = document.createRange()
  point.setStart(anchor.node, Math.min(anchor.offset, anchor.node.textContent?.length ?? 0))
  const after = matches.findIndex(
    (match) => match.compareBoundaryPoints(Range.START_TO_START, point) >= 0
  )
  return after === -1 ? matches.length - 1 : after
}
