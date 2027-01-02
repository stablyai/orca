// Filter the rail list over each prompt's first 200 characters, mapping matches back to original text offsets.

import {
  buildLocaleLowercaseIndex,
  type LocaleLowercaseIndex
} from '../../../../../../shared/locale-lowercase-index'
import {
  AGENT_SESSION_OUTLINE_PREVIEW_MAX_CHARS,
  truncateOutlinePreview
} from '../../../../../../shared/agent-session/view/messages/agent-session-conversation-outline'
import { getIntlLocale } from '@/i18n/i18n'
import type { NativeChatRailItem } from './native-chat-message-rail-items'

type NativeChatRailMatch = { start: number; end: number }

export type NativeChatRailResult = {
  item: NativeChatRailItem
  matches: readonly NativeChatRailMatch[]
}

// Items keep identity across stream frames, so each prompt is indexed once.
const searchIndexes = new WeakMap<NativeChatRailItem, LocaleLowercaseIndex>()

function searchIndexOf(item: NativeChatRailItem): LocaleLowercaseIndex {
  let index = searchIndexes.get(item)
  if (!index) {
    // Fallback labels ("Image attachment") describe the row, not its words, so they are not searchable.
    index = buildLocaleLowercaseIndex(
      truncateOutlinePreview(item.text, AGENT_SESSION_OUTLINE_PREVIEW_MAX_CHARS)
    )
    searchIndexes.set(item, index)
  }
  return index
}

export function filterNativeChatRailItems(
  items: readonly NativeChatRailItem[],
  query: string
): readonly NativeChatRailResult[] {
  const phrase = buildLocaleLowercaseIndex(query).text
  const words = [...new Set(phrase.split(/\s+/))]
  const results: NativeChatRailResult[] = []
  for (const item of items) {
    const index = searchIndexOf(item)
    // A typed phrase marks itself, not earlier copies of its words.
    const terms = index.text.includes(phrase) ? [phrase] : words
    if (!terms.every((term) => index.text.includes(term))) {
      continue
    }
    const matches = terms.map((term) => {
      const at = index.text.indexOf(term)
      const last = at + term.length - 1
      return {
        start: index.originalStartByNormalizedOffset?.[at] ?? at,
        end: index.originalEndByNormalizedOffset?.[last] ?? last + 1
      }
    })
    results.push({ item, matches })
  }
  return results
}

type NativeChatRailRowDisplay = {
  text: string
  marks: readonly NativeChatRailMatch[]
}

const LEADING_ELLIPSIS = '…'

let graphemes: Intl.Segmenter | null | undefined

/** Widen a range to whole graphemes, so neither the cut nor the mark splits a cluster. */
function graphemeRange(text: string, { start, end }: NativeChatRailMatch): NativeChatRailMatch {
  if (graphemes === undefined) {
    graphemes =
      typeof Intl.Segmenter === 'function'
        ? new Intl.Segmenter(getIntlLocale(), { granularity: 'grapheme' })
        : null
  }
  if (!graphemes || end <= start) {
    return { start, end }
  }
  const segments = graphemes.segment(text)
  const first = segments.containing(start)
  const last = segments.containing(end - 1)
  return {
    start: first?.index ?? start,
    end: last ? last.index + last.segment.length : end
  }
}

/** Keep the opening words when the first match fits before the trailing ellipsis. */
export function nativeChatRailRowDisplay(
  label: string,
  matches: readonly NativeChatRailMatch[],
  maxPrefix = 0
): NativeChatRailRowDisplay {
  const marks: NativeChatRailMatch[] = []
  const ranges = matches.map((match) => graphemeRange(label, match))
  for (const range of ranges.sort((a, b) => a.start - b.start)) {
    const last = marks.at(-1)
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end)
    } else {
      marks.push(range)
    }
  }
  const mark = marks[0]
  if (!mark || mark.start <= maxPrefix) {
    return { text: label, marks }
  }
  const space = label.indexOf(' ', mark.start - maxPrefix)
  const cut =
    space !== -1 && space < mark.start
      ? graphemeRange(label, { start: space, end: space + 1 }).end
      : mark.start
  const shift = LEADING_ELLIPSIS.length - cut
  return {
    text: LEADING_ELLIPSIS + label.slice(cut),
    marks: marks.map(({ start, end }) => ({ start: start + shift, end: end + shift }))
  }
}
