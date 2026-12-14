import { botPurposeSnippet, type BotSearchRange } from '../../../src/shared/bots/bot-sidebar-search'

/** About what a row's line shows of a purpose before it cuts. */
const PURPOSE_SHOWN = 32

/** A purpose cut to show its first match, without the cut's leading ellipsis. */
export function phonePurposeSnippet(
  purpose: string,
  ranges: BotSearchRange[]
): { text: string; ranges: BotSearchRange[] } {
  if ((ranges[0]?.start ?? 0) <= PURPOSE_SHOWN) {
    return { text: purpose, ranges }
  }
  const cut = botPurposeSnippet(purpose, ranges)
  // The snippet leads with a one-unit "…" when it cuts.
  return cut.text.startsWith('…')
    ? {
        text: cut.text.slice(1),
        ranges: cut.ranges.map(({ start, end }) => ({ start: start - 1, end: end - 1 }))
      }
    : cut
}
