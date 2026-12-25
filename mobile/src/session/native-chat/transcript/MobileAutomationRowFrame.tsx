import type { ReactNode } from 'react'
import { Check, Zap } from 'lucide-react-native'
import { Text, View } from 'react-native'
import type { AutomationRowMark } from '../../../../../src/shared/automations/automation-chat-row'
import { botWaitTimeFormat } from '../../../../../src/shared/bots/bot-row-line'
import { useMobileNativeChatMessageTimeLabel } from './messages/MobileNativeChatMessageTime'
import {
  MobileNativeChatDetailsSheet,
  useMobileNativeChatDetailsSheet
} from './kit/MobileNativeChatDetailsSheet'
import { MobileNativeChatNotificationRow } from './kit/MobileNativeChatNotificationRow'
import {
  MobileNativeChatStatusCard,
  type MobileNativeChatStatusCardProps
} from './kit/MobileNativeChatStatusCard'
import { MobileAutomationMark } from './MobileAutomationMark'
import { radii } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'

/** A time automation wording names ("Runs once at Tue 12:05 AM"): with its day when not today, as
 *  on the desktop, so a short timer across midnight doesn't read as today. */
export function mobileAutomationWordingTime(at: number, now = Date.now()): string {
  return new Intl.DateTimeFormat(undefined, botWaitTimeFormat(at, now)).format(at)
}

/** Every automation row in a phone chat, read like a notification: its trigger's mark, its name, what
 *  happened and when. A run that couldn't start is a red card with its one fix. Both open the details. */
export function MobileAutomationRowFrame({
  mark,
  state,
  name,
  preview,
  timestamp,
  failure,
  fontScale,
  testID,
  details
}: {
  mark: AutomationRowMark
  /** How a finished run came out, as a badge on its mark: seen at a glance, without reading. */
  state?: 'ran' | 'unfinished'
  name: string
  /** What happened, such as "Created · Every day at 8:30 AM". */
  preview: string
  timestamp: number | null
  failure?: {
    title: string
    meta: string | null
    action: MobileNativeChatStatusCardProps['action']
  }
  fontScale: number
  testID?: string
  /** What the row opens, in a sheet; none leaves it still. */
  details?: ReactNode
}): React.JSX.Element {
  const sheet = useMobileNativeChatDetailsSheet()
  const time = useMobileNativeChatMessageTimeLabel(timestamp, true)
  const opens = details !== undefined && details !== null && details !== false
  return (
    <>
      {failure ? (
        <MobileNativeChatStatusCard
          icon={Zap}
          tone="red"
          title={failure.title}
          meta={failure.meta}
          action={failure.action}
          onPress={opens ? sheet.show : undefined}
          fontScale={fontScale}
          testID={testID}
        />
      ) : (
        <MobileNativeChatNotificationRow
          leading={
            <View>
              <MobileAutomationMark mark={mark} />
              {state ? <MobileAutomationStateBadge state={state} /> : null}
            </View>
          }
          title={name}
          preview={preview}
          trailing={time?.short}
          onPress={opens ? sheet.show : undefined}
          fontScale={fontScale}
          testID={testID}
        />
      )}
      {opens ? (
        <MobileNativeChatDetailsSheet sheet={sheet} title={name} subtitle={preview}>
          {details}
        </MobileNativeChatDetailsSheet>
      ) : null}
    </>
  )
}

/** Green with a check when the run finished, amber with "!" when it couldn't. */
export function MobileAutomationStateBadge({
  state
}: {
  state: 'ran' | 'unfinished'
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  return (
    <View
      style={[
        styles.badge,
        { backgroundColor: state === 'ran' ? colors.statusGreen : colors.statusAmber }
      ]}
    >
      {state === 'ran' ? (
        <Check size={7} color="#ffffff" strokeWidth={4} />
      ) : (
        <Text style={styles.bang}>!</Text>
      )}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // Ringed in the chat's ground so it parts from the mark under it.
  badge: {
    position: 'absolute',
    right: -5,
    bottom: -4,
    width: 11,
    height: 11,
    borderRadius: radii.pill,
    borderWidth: 1.5,
    borderColor: colors.chatCanvas,
    alignItems: 'center',
    justifyContent: 'center'
  },
  bang: { color: '#ffffff', fontSize: 7, lineHeight: 8, fontWeight: '800' }
}))
