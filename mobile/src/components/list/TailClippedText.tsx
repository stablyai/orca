import type { ReactNode } from 'react'
import { Platform, StyleSheet, Text, type StyleProp, type TextStyle } from 'react-native'

/** One line that keeps the end of `children` in view and cuts its start, for a path. */
export function TailClippedText({
  style,
  children
}: {
  style: StyleProp<TextStyle>
  children: ReactNode
}) {
  return (
    <Text style={[style, styles.line]} numberOfLines={1} ellipsizeMode="head">
      <Text style={styles.words}>{children}</Text>
    </Text>
  )
}

// A browser cuts only where a line ends, so on the page this one ends on the left.
const styles = StyleSheet.create({
  line: Platform.select<TextStyle>({
    web: { writingDirection: 'rtl', textAlign: 'left' },
    default: {}
  }),
  words: Platform.select<TextStyle & { unicodeBidi?: string }>({
    web: { writingDirection: 'ltr', unicodeBidi: 'isolate' },
    default: {}
  })
})
