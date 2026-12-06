import type { StyleProp, TextStyle } from 'react-native'
import { cn, Text, View } from '../../ui/primitives'

// Paths and names differ at the end, so the end stays: "C:\Users\aleksandra.wisn…\source\repos".
const MAX_TAIL = 24

/** Where the kept end starts, in code points: the last path segment when short, else the last few characters. */
export function middleClipSplit(text: string): number {
  const chars = Array.from(text)
  const separator = Math.max(chars.lastIndexOf('/'), chars.lastIndexOf('\\'))
  if (separator > 0 && chars.length - separator <= MAX_TAIL) {
    return separator
  }
  return chars.length - Math.min(MAX_TAIL / 2, Math.floor(chars.length / 2))
}

/** One line cut in the middle (the page ignores ellipsizeMode="middle"): the start shrinks, the end stays. */
export function MiddleClippedText({
  style,
  className,
  children
}: {
  style?: StyleProp<TextStyle>
  /** The text style as classes, for callers on the design system. */
  className?: string
  children: string
}) {
  // Code points, so an emoji or other astral character is never cut in half.
  const chars = Array.from(children)
  const split = middleClipSplit(children)
  return (
    <View className="min-w-0 shrink flex-row" accessible accessibilityLabel={children}>
      <Text style={style} className={cn(className, 'shrink')} numberOfLines={1}>
        {chars.slice(0, split).join('')}
      </Text>
      {/* At most MAX_TAIL characters by the split, so it never needs to shrink. */}
      <Text style={style} className={cn(className, 'shrink-0')} numberOfLines={1}>
        {chars.slice(split).join('')}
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
