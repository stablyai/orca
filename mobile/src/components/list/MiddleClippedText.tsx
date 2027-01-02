import { StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native'
import { splitKeepingEdgeSpace } from '../text/middle-cut-split'

// Paths and names differ at the end, so the end stays: "C:\Users\aleksandra.wisn…\source\repos".
const MAX_TAIL = 24
const EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0F]/u
const WIDE_TEXT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303F\u30FB\u30FC\uFF01-\uFF60]/u

const graphemes =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null

function textUnits(text: string): string[] {
  return graphemes && /[^ -~]/.test(text)
    ? Array.from(graphemes.segment(text), (part) => part.segment)
    : Array.from(text)
}

// Estimate space in Latin letters. Keep the whole glyph that crosses a cut.
function fit(units: string[], budget: number, fromEnd = false): number {
  if (!graphemes) {
    return Math.min(units.length, budget)
  }
  let count = 0
  while (budget > 0 && count < units.length) {
    const unit = units[fromEnd ? units.length - 1 - count : count]!
    budget -= EMOJI.test(unit) ? 3 : WIDE_TEXT.test(unit) ? 2 : 1
    count++
  }
  return count
}

function middleClipSplit(units: string[]): number {
  const separator = units.findLastIndex((unit) => unit.includes('/') || unit.includes('\\'))
  if (separator > 0 && units.length - separator <= fit(units, MAX_TAIL, true)) {
    return separator
  }
  return units.length - Math.min(fit(units, MAX_TAIL / 2, true), Math.floor(units.length / 2))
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
  const cut = middleClipSplit(chars)
  let cutOffset = 0
  for (let i = 0; i < cut; i++) {
    cutOffset += chars[i]!.length
  }
  const [head, tail] = splitKeepingEdgeSpace(children, cutOffset)
  return (
    <View style={styles.frame} accessible accessibilityLabel={children}>
      <Text style={[style, styles.head]} numberOfLines={1}>
        {head}
      </Text>
      <Text style={[style, styles.tail]} numberOfLines={1}>
        {tail}
      </Text>
    </View>
  )
}

/** A label's name cut to fit one button line: "northwind-in…-frontend". */
export function middleClipName(name: string, max = 28): string {
  const chars = textUnits(name)
  if (chars.length <= max && fit(chars, max) === chars.length) {
    return name
  }
  const tail = Math.floor((max - 1) / 3)
  const left = fit(chars, max - 1 - tail)
  const right = chars.length - fit(chars, tail, true)
  return left < right ? `${chars.slice(0, left).join('')}…${chars.slice(right).join('')}` : name
}

const styles = StyleSheet.create({
  frame: { flexDirection: 'row', flexShrink: 1, minWidth: 0 },
  head: { flexShrink: 1 },
  tail: { flexShrink: 0 }
})
