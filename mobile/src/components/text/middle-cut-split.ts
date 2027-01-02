import {
  isHighSurrogate,
  isLowSurrogate,
  sliceAtGraphemeCodeUnitLimit
} from '#shared/text/surrogate-safe-text-slice'

// Room kept for the end of a long name: its extension and a few letters before it.
const NAME_END = 6

// Fallback when Intl.Segmenter is absent: covers UAX #29 GB9/GB9a extenders (conservatively all \p{M}) and GB9b Prepend.
const SPACE_EXTENDER = /^[\p{M}\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D\u0E33\u0EB3]/u
const PREPEND =
  /^[\u0600-\u0605\u06DD\u070F\u0890\u0891\u08E2\u0D4E\u{110BD}\u{110CD}\u{111C2}\u{111C3}\u{113D1}\u{1193F}\u{11941}\u{11A84}-\u{11A89}\u{11D46}\u{11F02}]/u

let graphemeSegmenter: Intl.Segmenter | undefined

function getGraphemeSegmenter(): Intl.Segmenter | null {
  if (typeof Intl === 'undefined' || typeof Intl.Segmenter !== 'function') {
    return null
  }
  graphemeSegmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  return graphemeSegmenter
}

function previousCodePointStart(text: string, index: number): number {
  if (index <= 0) {
    return 0
  }
  return index >= 2 &&
    isHighSurrogate(text.charCodeAt(index - 2)) &&
    isLowSurrogate(text.charCodeAt(index - 1))
    ? index - 2
    : index - 1
}

function isPrecededByPrepend(
  text: string,
  index: number,
  segmenter: Intl.Segmenter | null
): boolean {
  if (index <= 0) {
    return false
  }
  const prev = previousCodePointStart(text, index)
  if (segmenter) {
    const seg = segmenter.segment(text.slice(prev, index + 1)).containing(index - prev)
    return seg !== undefined && seg.index === 0
  }
  return PREPEND.test(text.slice(prev, index))
}

function rewindPrepend(text: string, index: number, segmenter: Intl.Segmenter | null): number {
  let cursor = index
  while (cursor > 0 && isPrecededByPrepend(text, cursor, segmenter)) {
    cursor = previousCodePointStart(text, cursor)
  }
  return cursor
}

function isStandaloneSpaceAt(
  text: string,
  index: number,
  segmenter: Intl.Segmenter | null
): boolean {
  if (index < 0 || index >= text.length || text[index] !== ' ') {
    return false
  }
  if (segmenter) {
    // Include one preceding and one following code point (up to 2 UTF-16 units each) for UAX #29 GB9/GB9a/GB9b.
    const before = previousCodePointStart(text, index)
    return (
      segmenter.segment(text.slice(before, index + 3)).containing(index - before)?.segment === ' '
    )
  }
  return (
    !isPrecededByPrepend(text, index, null) &&
    !SPACE_EXTENDER.test(text.slice(index + 1, index + 3))
  )
}

function spaceClusterStartBefore(
  text: string,
  split: number,
  segmenter: Intl.Segmenter | null
): number {
  if (split <= 0 || split >= text.length) {
    return split
  }
  if (text[split] === ' ') {
    return rewindPrepend(text, split, segmenter)
  }
  if (!SPACE_EXTENDER.test(text.slice(split, split + 2))) {
    return split
  }
  let cursor = split
  while (cursor > 0) {
    const prev = previousCodePointStart(text, cursor)
    if (text[prev] === ' ') {
      if (segmenter) {
        // Confirm with Intl.Segmenter so fallback over-matches (e.g. Myanmar Mc) never pull back a true boundary.
        const seg = segmenter.segment(text.slice(prev, split + 2)).containing(split - prev)
        if (!seg || seg.index !== 0) {
          return split
        }
      }
      return rewindPrepend(text, prev, segmenter)
    }
    if (!SPACE_EXTENDER.test(text.slice(prev, cursor))) {
      return split
    }
    cursor = prev
  }
  return split
}

/** Split `text` at `cut`, keeping a standalone plain space on the left as U+00A0 without splitting a space-based grapheme cluster. */
export function splitKeepingEdgeSpace(text: string, cut: number): [string, string] {
  const clamped = Number.isNaN(cut) ? 0 : Math.trunc(cut)
  let split = Math.max(0, Math.min(clamped, text.length))
  if (
    split > 0 &&
    split < text.length &&
    isHighSurrogate(text.charCodeAt(split - 1)) &&
    isLowSurrogate(text.charCodeAt(split))
  ) {
    split -= 1
  }
  const segmenter = getGraphemeSegmenter()
  let replaceTrailingSpace = false
  if (isStandaloneSpaceAt(text, split, segmenter)) {
    split += 1
    replaceTrailingSpace = true
  } else {
    // Without Intl.Segmenter (or on an interior cut), avoid leaving a space split from its combining marks or Prepend.
    split = spaceClusterStartBefore(text, split, segmenter)
    replaceTrailingSpace = split > 0 && isStandaloneSpaceAt(text, split - 1, segmenter)
  }
  // A plain space at the edge of a piece is not drawn. At the start of the end, a strike would show it.
  const head = replaceTrailingSpace ? `${text.slice(0, split - 1)}\u00a0` : text.slice(0, split)
  return [head, text.slice(split)]
}

/** Split a long file name into middle-cut start/end pieces, or return `null` when it fits uncut. */
export function splitMiddleCutFileName(name: string): [string, string] | null {
  const dot = name.lastIndexOf('.')
  const keep = dot > 0 ? name.length - dot + NAME_END : NAME_END * 2
  if (name.length <= keep * 2) {
    return null
  }
  const cut = sliceAtGraphemeCodeUnitLimit(name, name.length - keep).length
  return splitKeepingEdgeSpace(name, cut)
}
