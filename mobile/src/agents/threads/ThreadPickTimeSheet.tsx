import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import {
  customSnoozeUntil,
  snoozeDateAt
} from '../../../../src/shared/threads/thread-snooze-choices'
import { formatPhoneSnoozeTime } from '../../bots/items/bot-item-snooze-time'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { SheetPrimaryButton } from '../../components/sheets/SheetPrimaryButton'
import { useNow } from '../../hooks/use-now'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { SnoozeTimeWheel, slotTime } from './SnoozeTimeWheel'

const WEEKS = 3
// 9:00 in the morning, two days on: tomorrow's is already a choice of its own.
const FIRST_SLOT = 18
const FIRST_DAY = 2

/** Any half hour of the next three weeks: the day and the hour on one sheet, whose button says the result. */
export function ThreadPickTimeSheet(props: {
  visible: boolean
  subtitle: string
  onClose: () => void
  onSnooze: (until: number) => void
}) {
  return (
    <BottomDrawer visible={props.visible} onClose={props.onClose} dragContentToDismiss={false}>
      <PickTime {...props} />
    </BottomDrawer>
  )
}

// Its own component, so each opening starts from the same day and hour.
function PickTime(props: Parameters<typeof ThreadPickTimeSheet>[0]) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const locale = intlLocaleFor(useMobileUiLocale())
  const now = useNow(30_000, props.visible)
  const today = snoozeDateAt(new Date(now), 0, 0)
  const [day, setDay] = useState(() => snoozeDateAt(new Date(), FIRST_DAY, 0))
  const [slot, setSlot] = useState(FIRST_SLOT)
  const monday = snoozeDateAt(today, -((today.getDay() + 6) % 7), 0)
  const days = Array.from({ length: WEEKS * 7 }, (_, at) => snoozeDateAt(monday, at, 0))
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'narrow' })
  const fullDay = new Intl.DateTimeFormat(locale, {
    weekday: 'long',
    month: 'long',
    day: 'numeric'
  })
  const until = customSnoozeUntil(day, slotTime(slot), now)
  return (
    <>
      <SheetHeader title={t('agents.threads.pickTime', 'Pick a time')} subtitle={props.subtitle} />
      <View style={styles.calendar}>
        <Text style={styles.month}>
          {new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(day)}
        </Text>
        <View style={styles.week}>
          {days.slice(0, 7).map((date) => (
            <Text key={date.getTime()} style={styles.weekday}>
              {weekday.format(date)}
            </Text>
          ))}
        </View>
        <View style={styles.days}>
          {days.map((date) => {
            const past = date < today
            const picked = date.getTime() === day.getTime()
            return (
              <Pressable
                key={date.getTime()}
                disabled={past}
                onPress={() => setDay(date)}
                style={styles.day}
                accessibilityRole="button"
                accessibilityLabel={fullDay.format(date)}
                accessibilityState={{ selected: picked, disabled: past }}
              >
                <View style={[styles.dayFace, picked && styles.dayFacePicked]}>
                  <Text
                    style={[styles.dayText, past && styles.dayPast, picked && styles.dayTextPicked]}
                  >
                    {date.getDate()}
                  </Text>
                </View>
                {date.getTime() === today.getTime() && !picked ? (
                  <View style={styles.today} />
                ) : null}
              </Pressable>
            )
          })}
        </View>
      </View>
      <View style={styles.time}>
        <SnoozeTimeWheel slot={slot} locale={locale} onSlot={setSlot} />
      </View>
      <SheetPrimaryButton
        label={
          until === null
            ? t('agents.threads.pickLater', 'Pick a later time')
            : t('agents.threads.snoozeUntil', 'Snooze until {{when}}', {
                when: formatPhoneSnoozeTime(until, now, locale)
              })
        }
        disabled={until === null}
        onPress={() => {
          // The minute may have passed since it was drawn.
          const picked = customSnoozeUntil(day, slotTime(slot), Date.now())
          if (picked !== null) {
            props.onClose()
            props.onSnooze(picked)
          }
        }}
      />
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  calendar: {
    marginTop: spacing.lg,
    paddingHorizontal: 10,
    paddingTop: 14,
    paddingBottom: spacing.sm,
    borderRadius: radii.surface,
    backgroundColor: colors.sheetGroup
  },
  month: {
    ...type.rowTitle,
    paddingHorizontal: 6,
    paddingBottom: 10,
    fontWeight: '600',
    color: colors.textPrimary
  },
  week: { flexDirection: 'row' },
  weekday: {
    ...type.meta,
    flex: 1,
    paddingBottom: spacing.xs,
    textAlign: 'center',
    color: colors.textMuted
  },
  days: { flexDirection: 'row', flexWrap: 'wrap' },
  day: { width: `${100 / 7}%`, height: 42, alignItems: 'center', justifyContent: 'center' },
  dayFace: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center'
  },
  // Android draws a square when the corners come before the fill.
  dayFacePicked: { borderRadius: radii.pill, backgroundColor: colors.surfaceBright },
  dayText: { ...type.rowTitle, fontVariant: ['tabular-nums'], color: colors.textPrimary },
  dayPast: { color: colors.textMuted, opacity: 0.5 },
  dayTextPicked: { fontWeight: '600', color: colors.bgBase },
  today: {
    position: 'absolute',
    bottom: spacing.xs,
    width: 4,
    height: 4,
    borderRadius: radii.pill,
    backgroundColor: colors.textPrimary
  },
  time: { marginTop: spacing.md, marginBottom: spacing.lg }
}))
