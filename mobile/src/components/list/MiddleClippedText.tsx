import { StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native'

// Paths and names differ at the end, so the end stays: "C:\Users\aleksandra.wisn…\source\repos".
const MAX_TAIL = 24

let cachedSegmenterCtor: typeof Intl.Segmenter | undefined
let cachedGraphemeSegmenter: Intl.Segmenter | null = null

function getGraphemeSegmenter(): Intl.Segmenter | null {
  const SegmenterCtor = typeof Intl !== 'undefined' ? Intl.Segmenter : undefined
  if (typeof SegmenterCtor !== 'function') {
    return null
  }
  if (cachedSegmenterCtor !== SegmenterCtor || !cachedGraphemeSegmenter) {
    cachedSegmenterCtor = SegmenterCtor
    cachedGraphemeSegmenter = new SegmenterCtor(undefined, { granularity: 'grapheme' })
  }
  return cachedGraphemeSegmenter
}

function segmentGraphemes(segmenter: Intl.Segmenter, text: string): string[] {
  return Array.from(segmenter.segment(text), (part) => part.segment)
}

function middleClipSplitParts(parts: readonly string[]): number {
  let trimmedEnd = parts.length
  while (trimmedEnd > 1 && (parts[trimmedEnd - 1] === '/' || parts[trimmedEnd - 1] === '\\')) {
    trimmedEnd -= 1
  }
  const separator = Math.max(
    parts.lastIndexOf('/', trimmedEnd - 1),
    parts.lastIndexOf('\\', trimmedEnd - 1)
  )
  if (separator > 0 && parts.length - separator <= MAX_TAIL) {
    return separator
  }
  return parts.length - Math.min(MAX_TAIL / 2, Math.floor(parts.length / 2))
}

/** Where the kept end starts, in grapheme clusters: the last path segment when short, else the last few graphemes. */
export function middleClipSplit(text: string): number {
  const segmenter = getGraphemeSegmenter()
  if (!segmenter) {
    return 0
  }
  return middleClipSplitParts(segmentGraphemes(segmenter, text))
}

/** One line cut in the middle (the page ignores ellipsizeMode="middle"): the start shrinks, the end stays. */
export function MiddleClippedText({
  style,
  children
}: {
  style: StyleProp<TextStyle>
  children: string
}) {
  const segmenter = getGraphemeSegmenter()
  if (!segmenter) {
    return (
      <View style={styles.frame} accessible accessibilityLabel={children}>
        <Text style={[style, styles.head]} numberOfLines={1} ellipsizeMode="middle">
          {children}
        </Text>
      </View>
    )
  }
  // Grapheme clusters, so an emoji, flag, or combining sequence is never split across Text nodes.
  const parts = segmentGraphemes(segmenter, children)
  const split = middleClipSplitParts(parts)
  return (
    <View style={styles.frame} accessible accessibilityLabel={children}>
      <Text style={[style, styles.head]} numberOfLines={1}>
        {parts.slice(0, split).join('')}
      </Text>
      <Text style={[style, styles.tail]} numberOfLines={1}>
        {parts.slice(split).join('')}
      </Text>
    </View>
  )
}

/** A label's name cut to fit one button line: "northwind-in…-frontend". */
export function middleClipName(name: string, max = 28): string {
  const chars = Array.from(name)
  if (chars.length <= max) {
    return name
  }
  const tail = Math.floor((max - 1) / 3)
  return `${chars.slice(0, max - 1 - tail).join('')}…${chars.slice(chars.length - tail).join('')}`
}

const styles = StyleSheet.create({
  frame: { flexDirection: 'row', flexShrink: 1, minWidth: 0 },
  head: { flexShrink: 1 },
  // At most MAX_TAIL characters by the split, so it never needs to shrink.
  tail: { flexShrink: 0 }
})
