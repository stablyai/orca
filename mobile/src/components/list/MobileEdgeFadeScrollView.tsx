import { useRef, useState, type ReactNode } from 'react'
import { ScrollView, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'
import { spacing } from '../../theme/mobile-theme'
import { MobileEdgeFade } from './MobileEdgeFade'

/** A shrinkable vertical scroll that fades at whichever edge hides more. */
export function MobileEdgeFadeScrollView({
  fadeColor,
  contentContainerStyle,
  children
}: {
  /** The opaque surface under it. */
  fadeColor: string
  contentContainerStyle?: StyleProp<ViewStyle>
  children: ReactNode
}): React.JSX.Element {
  const metrics = useRef({ offset: 0, viewport: 0, content: 0 })
  const [hidden, setHidden] = useState({ above: false, below: false })
  const measure = (next: Partial<typeof metrics.current>) => {
    const { offset, viewport, content } = Object.assign(metrics.current, next)
    const end = viewport > 0 ? content - viewport : 0
    // Content that shrank can leave the last offset past its end.
    const above = Math.min(offset, end) > 1
    const below = end - offset > 1
    setHidden((prev) => (prev.above === above && prev.below === below ? prev : { above, below }))
  }
  return (
    <View style={styles.frame}>
      <ScrollView
        contentContainerStyle={contentContainerStyle}
        nestedScrollEnabled
        scrollEventThrottle={32}
        onScroll={(event) => measure({ offset: event.nativeEvent.contentOffset.y })}
        onLayout={(event) => measure({ viewport: event.nativeEvent.layout.height })}
        onContentSizeChange={(_width, height) => measure({ content: height })}
      >
        {children}
      </ScrollView>
      {hidden.above ? <MobileEdgeFade edge="top" size={spacing.xl} color={fadeColor} /> : null}
      {hidden.below ? <MobileEdgeFade edge="bottom" size={spacing.xl} color={fadeColor} /> : null}
    </View>
  )
}

const styles = StyleSheet.create({
  frame: { flexGrow: 1, flexShrink: 1, minHeight: 0 }
})
