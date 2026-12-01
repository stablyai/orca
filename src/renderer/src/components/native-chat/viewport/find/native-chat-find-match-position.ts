import { nativeChatFindGeometry } from './native-chat-find-visibility'

export type MatchAnchor = { node: Node; offset: number }
export function anchorOf(range: Range | undefined): MatchAnchor | null {
  return range ? { node: range.startContainer, offset: range.startOffset } : null
}

export function firstVisibleMatch(
  matches: readonly Range[],
  scroller: Element | null,
  bar: DOMRectReadOnly | null
): { index: number; inView: boolean } {
  if (matches.length === 0) {
    return { index: -1, inView: false }
  }
  if (!scroller) {
    return { index: 0, inView: false }
  }
  const geometry = nativeChatFindGeometry(scroller)
  const viewTop = scroller.getBoundingClientRect().top
  let below = -1
  for (const [index, match] of matches.entries()) {
    const rect = match.getBoundingClientRect()
    if (rect.bottom < viewTop) {
      continue
    }
    if (geometry.inView(match, bar)) {
      return { index, inView: true }
    }
    if (below === -1 && rect.top >= viewTop) {
      below = index
    }
  }
  return { index: below === -1 ? matches.length - 1 : below, inView: false }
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
