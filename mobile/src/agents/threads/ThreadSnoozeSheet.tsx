import { useState } from 'react'
import { StyleSheet, Text } from 'react-native'
import {
  threadSnoozeChoices,
  type ThreadSnoozeChoiceId
} from '#shared/threads/thread-snooze-choices'
import { formatPhoneSnoozeTime } from '../../bots/items/bot-item-snooze-time'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { BottomDrawerModalHost } from '../../components/bottom-drawer/bottom-drawer-modal-host'
import { ListGroup, ListRow } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useNow } from '../../hooks/use-now'
import type { Translate } from '../../i18n/mobile-i18n'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { spacing, type } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { ThreadPickTimeSheet } from './ThreadPickTimeSheet'

export function snoozeChoiceLabel(id: ThreadSnoozeChoiceId, t: Translate): string {
  switch (id) {
    case 'quarter-hour':
      return t('agents.threads.snoozeQuarterHour', '15 minutes')
    case 'hour':
      return t('agents.threads.snoozeHour', '1 hour')
    case 'three-hours':
      return t('agents.threads.snoozeThreeHours', '3 hours')
    case 'tomorrow':
      return t('agents.threads.snoozeTomorrow', 'Tomorrow')
    case 'next-week':
      return t('agents.threads.snoozeNextWeek', 'Next week')
  }
}

type SheetProps = {
  visible: boolean
  /** The thread's title. */
  subtitle: string
  onClose: () => void
  onSnooze: (until: number) => void
}

/** Snooze's sheets, one Modal for both: iOS can't put one away and raise the next in the same beat. */
export function ThreadSnoozeSheet(props: SheetProps) {
  const [picking, setPicking] = useState(false)
  const close = () => {
    setPicking(false)
    props.onClose()
  }
  return (
    <BottomDrawerModalHost>
      <BottomDrawer visible={props.visible && !picking} onClose={props.onClose}>
        <SnoozeChoices {...props} onPick={() => setPicking(true)} />
      </BottomDrawer>
      <ThreadPickTimeSheet {...props} visible={props.visible && picking} onClose={close} />
    </BottomDrawerModalHost>
  )
}

/** Desktop's snooze times, each with the hour it means on this phone; worked out only while the sheet is up. */
function SnoozeChoices(props: SheetProps & { onPick: () => void }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const locale = intlLocaleFor(useMobileUiLocale())
  const now = useNow(30_000, props.visible)
  return (
    <>
      <SheetHeader title={t('agents.threads.snooze', 'Snooze')} subtitle={props.subtitle} />
      <ListGroup style={styles.choices}>
        {threadSnoozeChoices(new Date(now)).map(({ id, until }) => {
          const shown = until(new Date(now))
          // "Tomorrow" stays the day it named, even pressed just past midnight.
          const day = id === 'tomorrow' || id === 'next-week'
          return (
            <ListRow
              key={id}
              title={snoozeChoiceLabel(id, t)}
              value={formatPhoneSnoozeTime(shown, now, locale)}
              onPress={() => {
                props.onClose()
                props.onSnooze(day ? shown : until(new Date()))
              }}
            />
          )
        })}
      </ListGroup>
      <ListGroup style={styles.pick}>
        <ListRow
          title={t('agents.threads.pickTime', 'Pick a time')}
          navigates
          onPress={props.onPick}
        />
      </ListGroup>
      <Text style={[styles.note, { color: colors.textMuted }]}>
        {t('agents.threads.snoozeEarly', 'Comes back early if it needs you or fails.')}
      </Text>
    </>
  )
}

const styles = StyleSheet.create({
  choices: { marginTop: spacing.lg },
  pick: { marginTop: spacing.md },
  note: { ...type.footnote, paddingHorizontal: spacing.lg, paddingTop: 10 }
})
