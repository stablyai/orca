import { useEffect } from 'react'
import { Text, View } from 'react-native'
import Animated, {
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { EASE_OUT } from '../components/motion/sheet-motion-values'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import type { AnnouncementPage } from './announcement'

const TURN_MS = 320
const SHIFT = 18

/** Every page's words over each other, so the block is as tall as the longest and never resizes. */
export function AnnouncementCopy(props: {
  pages: readonly AnnouncementPage[]
  page: number
  moving: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.stack}>
      {props.pages.map((page, index) => (
        <PageWords
          key={page.id}
          page={page}
          side={Math.sign(index - props.page)}
          moving={props.moving}
        />
      ))}
    </View>
  )
}

function PageWords(props: { page: AnnouncementPage; side: number; moving: boolean }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { side, moving } = props
  const at = useSharedValue(side)
  useEffect(() => {
    at.set(
      withTiming(side, {
        duration: TURN_MS,
        easing: Easing.bezier(...EASE_OUT),
        reduceMotion: ReduceMotion.Never
      })
    )
  }, [at, side])
  const style = useAnimatedStyle(
    () => ({
      // Gone by half way, so two pages of words never read over each other.
      opacity: Math.max(0, 1 - Math.abs(at.get()) * 2),
      transform: [{ translateX: moving ? at.get() * SHIFT : 0 }]
    }),
    [at, moving]
  )
  const shown = side === 0
  return (
    <Animated.View
      style={[styles.page, style]}
      pointerEvents="none"
      aria-hidden={!shown}
      accessibilityElementsHidden={!shown}
      importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
    >
      <Text style={styles.title} accessibilityRole="header">
        {props.page.title(t)}
      </Text>
      <Text style={styles.body}>{props.page.body(t)}</Text>
    </Animated.View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  stack: { flexDirection: 'row' },
  // Each page takes the full width and gives it back, which lays them over each other.
  page: { width: '100%', marginRight: '-100%' },
  title: { ...type.pageTitle, color: colors.textPrimary, marginBottom: spacing.xsm },
  body: { ...type.body, color: colors.textSecondary }
}))
