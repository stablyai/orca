import { StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native'

// Paths and names differ at the end, so the end stays: "C:\Users\aleksandra.wisn…\source\repos".
const MAX_TAIL = 24

const graphemes =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null

function textUnits(text: string): string[] {
  return graphemes ? Array.from(graphemes.segment(text), (part) => part.segment) : Array.from(text)
}

/** Where the kept end starts, in graphemes: the last path segment when short, else the last few characters. */
export function middleClipSplit(text: string): number {
  const units = textUnits(text)
  // A combining mark after a separator shares its grapheme.
  const separator = units.findLastIndex((unit) => unit.startsWith('/') || unit.startsWith('\\'))
  if (separator > 0 && units.length - separator <= MAX_TAIL) {
    return separator
  }
  return units.length - Math.min(MAX_TAIL / 2, Math.floor(units.length / 2))
}

/** One line cut in the middle (the page ignores ellipsizeMode="middle"): the start shrinks, the end stays. */
export function MiddleClippedText({
  style,
  children
}: {
  style: StyleProp<TextStyle>
  children: string
}) {
  const chars = textUnits(children)
  const split = middleClipSplit(children)
  return (
    <View style={styles.frame} accessible accessibilityLabel={children}>
      <Text style={[style, styles.head]} numberOfLines={1}>
        {chars.slice(0, split).join('')}
      </Text>
      <Text style={[style, styles.tail]} numberOfLines={1}>
        {chars.slice(split).join('')}
      </Text>
    </View>
  )
}

/** A label's name cut to fit one button line: "northwind-in…-frontend". */
export function middleClipName(name: string, max = 28): string {
  const chars = textUnits(name)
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
