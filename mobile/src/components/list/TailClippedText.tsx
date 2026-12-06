import type { ReactNode } from 'react'
import { Text, type StyleProp, type TextStyle } from 'react-native'
import { View } from '../../ui/primitives'

// Set after the caller's text style, which must not let the line shrink.
const NO_SHRINK = { flexShrink: 0 } as const

// One line that keeps the end of `children` in view, cut from the left (the page ignores ellipsizeMode="head"); `after` follows it and is cut on the right.
export function TailClippedText({
  style,
  children,
  after
}: {
  style: StyleProp<TextStyle>
  children: ReactNode
  after?: ReactNode
}) {
  return (
    <View className="flex-row overflow-hidden">
      {/* As wide as its line up to the frame; flex-end pushes a longer line's start off the left edge. */}
      <View className="max-w-full shrink-0 flex-row justify-end overflow-hidden">
        <Text style={[style, NO_SHRINK]}>{children}</Text>
      </View>
      {after ? <Text style={[style, NO_SHRINK]}>{after}</Text> : null}
    </View>
  )
}
