import { useEffect } from 'react'
import { Pressable, View } from 'react-native'
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { radii } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import type { AnnouncementPage } from './announcement'

const BAR_WIDTH = 20

/** One short bar per page; the current one fills while its page is on its own timer. */
export function AnnouncementProgress(props: {
  page: number
  pages: readonly AnnouncementPage[]
  turning: boolean
  onSelect: (page: number) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const count = props.pages.length
  return (
    <View style={styles.row}>
      {props.pages.map(({ id, ms }, index) => (
        <Pressable
          key={id}
          hitSlop={{ top: 14, bottom: 14, left: 2, right: 3 }}
          accessibilityRole="button"
          accessibilityState={{ selected: index === props.page }}
          accessibilityLabel={t('whatsNew.page', 'Page {{number}} of {{count}}', {
            number: index + 1,
            count
          })}
          onPress={() => props.onSelect(index)}
          style={styles.bar}
        >
          {index < props.page ? (
            <View style={styles.fill} />
          ) : index === props.page ? (
            <CurrentFill key={props.turning ? 'turning' : 'still'} ms={props.turning ? ms : 0} />
          ) : null}
        </Pressable>
      ))}
    </View>
  )
}

function CurrentFill({ ms }: { ms: number }) {
  const styles = useThemedStyles(stylesSheet)
  const progress = useSharedValue(ms > 0 ? 0 : 1)
  useEffect(() => {
    if (ms > 0) {
      progress.set(withTiming(1, { duration: ms, easing: Easing.linear }))
    }
  }, [ms, progress])
  const style = useAnimatedStyle(
    () => ({ transform: [{ translateX: (progress.get() - 1) * BAR_WIDTH }] }),
    [progress]
  )
  return <Animated.View style={[styles.fill, style]} />
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: { flexDirection: 'row', gap: 5, marginBottom: 14 },
  bar: {
    width: BAR_WIDTH,
    height: 4,
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill,
    overflow: 'hidden'
  },
  fill: { flex: 1, borderRadius: radii.pill, backgroundColor: colors.textPrimary }
}))
