import { StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native'

// Paths and names differ at the end, so the end stays: "C:\Users\aleksandra.wisn…\source\repos".
const MAX_TAIL = 24

/** Where the kept end starts: the last path segment when it is short, else the last few characters. */
export function middleClipSplit(text: string): number {
  const separator = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'))
  if (separator > 0 && text.length - separator <= MAX_TAIL) {
    return separator
  }
  return text.length - Math.min(MAX_TAIL / 2, Math.floor(text.length / 2))
}

/** One line cut in the middle (the page ignores ellipsizeMode="middle"): the start shrinks, the end stays. */
export function MiddleClippedText({
  style,
  children
}: {
  style: StyleProp<TextStyle>
  children: string
}) {
  const split = middleClipSplit(children)
  return (
    <View style={styles.frame} accessible accessibilityLabel={children}>
      <Text style={[style, styles.head]} numberOfLines={1}>
        {children.slice(0, split)}
      </Text>
      <Text style={[style, styles.tail]} numberOfLines={1}>
        {children.slice(split)}
      </Text>
    </View>
  )
}

/** A label's name cut to fit one button line: "northwind-in…-frontend". */
export function middleClipName(name: string, max = 28): string {
  if (name.length <= max) {
    return name
  }
  const tail = Math.floor((max - 1) / 3)
  return `${name.slice(0, max - 1 - tail)}…${name.slice(name.length - tail)}`
}

const styles = StyleSheet.create({
  frame: { flexDirection: 'row', flexShrink: 1, minWidth: 0 },
  head: { flexShrink: 1 },
  // At most MAX_TAIL characters by the split, so it never needs to shrink.
  tail: { flexShrink: 0 }
})
