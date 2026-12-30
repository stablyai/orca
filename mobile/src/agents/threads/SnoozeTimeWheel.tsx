import { useMemo, useRef } from 'react'
import {
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
  type ViewStyle
} from 'react-native'
import { MobileEdgeFade } from '../../components/list/MobileEdgeFade'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerSelection } from '../../platform/haptics/haptics'
import { radii } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

const STEP = 38
const SLOTS = 48
const PAD = STEP + 4
// Android drops the fraction of a pixel from a snap interval, which adds up over a day of rows.
const STOPS = Array.from({ length: SLOTS }, (_, at) => at * STEP)

/** A half hour of the day, counted from midnight, as "09:30". */
export const slotTime = (slot: number): string =>
  `${String(Math.floor(slot / 2)).padStart(2, '0')}:${slot % 2 ? '30' : '00'}`

// React Native Web has no snap interval; the browser's own snapping stands in.
const onWeb = (style: object): ViewStyle | null =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: React Native Web passes CSS names it doesn't know through, and native never gets them.
  Platform.OS === 'web' ? (style as ViewStyle) : null
const WEB_WHEEL = onWeb({ scrollSnapType: 'y mandatory' })
const WEB_ROW = onWeb({ scrollSnapAlign: 'center' })

/** The day's half hours on a wheel; the one in the band is picked. */
export function SnoozeTimeWheel(props: {
  slot: number
  locale: string
  onSlot: (slot: number) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { slot, onSlot, locale } = props
  const wheel = useRef<ScrollViewInstance>(null)
  const start = useRef(slot * STEP)
  const placed = useRef(false)
  const names = useMemo(() => {
    const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' })
    // A day without a clock change, so every half hour of the wheel exists.
    return Array.from({ length: SLOTS }, (_, at) =>
      time.format(new Date(2026, 0, 1, Math.floor(at / 2), at % 2 ? 30 : 0))
    )
  }, [locale])
  const follow = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!placed.current) {
      return
    }
    const next = Math.max(
      0,
      Math.min(SLOTS - 1, Math.round(event.nativeEvent.contentOffset.y / STEP))
    )
    if (next !== slot) {
      triggerSelection()
      onSlot(next)
    }
  }
  const goTo = (next: number) => {
    if (next >= 0 && next < SLOTS) {
      wheel.current?.scrollTo({ y: next * STEP, animated: true })
      onSlot(next)
    }
  }
  return (
    <View
      style={styles.frame}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={t('agents.threads.snoozeTime', 'Time')}
      accessibilityValue={{ text: names[slot] }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={({ nativeEvent }) =>
        goTo(slot + (nativeEvent.actionName === 'increment' ? 1 : -1))
      }
    >
      <View style={styles.band} />
      <ScrollView
        ref={wheel}
        style={[styles.wheel, WEB_WHEEL]}
        contentContainerStyle={styles.rows}
        // Android scrolls the sheet instead of a list inside it without this.
        nestedScrollEnabled
        showsVerticalScrollIndicator={false}
        snapToOffsets={STOPS}
        decelerationRate="fast"
        scrollEventThrottle={16}
        onScroll={follow}
        // Placed once its rows have a height: an offset set before that is dropped.
        onContentSizeChange={() => {
          if (!placed.current) {
            wheel.current?.scrollTo({ y: start.current, animated: false })
            requestAnimationFrame(() => {
              placed.current = true
            })
          }
        }}
      >
        {names.map((name, at) => (
          <Pressable key={name} style={[styles.row, WEB_ROW]} onPress={() => goTo(at)}>
            <Text style={[styles.time, at === slot && styles.picked]}>{name}</Text>
          </Pressable>
        ))}
      </ScrollView>
      <MobileEdgeFade edge="top" size={STEP} color={colors.sheetGroup} />
      <MobileEdgeFade edge="bottom" size={STEP} color={colors.sheetGroup} />
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  frame: {
    height: STEP * 3 + 8,
    borderRadius: radii.surface,
    backgroundColor: colors.sheetGroup,
    overflow: 'hidden'
  },
  band: {
    position: 'absolute',
    left: 8,
    right: 8,
    top: PAD,
    height: STEP,
    borderRadius: radii.control,
    backgroundColor: colors.translucentFill
  },
  wheel: { flex: 1 },
  rows: { paddingVertical: PAD },
  row: { height: STEP, alignItems: 'center', justifyContent: 'center' },
  time: {
    fontSize: 19,
    lineHeight: 24,
    fontVariant: ['tabular-nums'],
    color: colors.textMuted
  },
  picked: { fontWeight: '500', color: colors.textPrimary }
}))
