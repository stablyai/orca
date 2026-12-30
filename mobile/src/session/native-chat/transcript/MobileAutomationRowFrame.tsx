import type { ReactNode } from 'react'
import { CircleAlert } from 'lucide-react-native'
import type { AutomationRowMark } from '../../../../../src/shared/automations/automation-chat-row'
import { botWaitTimeFormat } from '../../../../../src/shared/bots/sidebar/bot-row-line'
import { useMobileNativeChatMessageTimeLabel } from './messages/MobileNativeChatMessageTime'
import {
  MobileNativeChatDetailsSheet,
  MobileNativeChatSheetButton,
  useMobileNativeChatDetailsSheet
} from './kit/MobileNativeChatDetailsSheet'
import {
  MobileNativeChatNotificationRow,
  NOTIFICATION_MARK
} from './kit/MobileNativeChatNotificationRow'
import { MobileAutomationMark } from './MobileAutomationMark'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'

/** A time automation wording names ("Runs once at Tue 12:05 AM"): with its day when not today, as
 *  on the desktop, so a short timer across midnight doesn't read as today. */
export function mobileAutomationWordingTime(
  at: number,
  intlLocale: string,
  now = Date.now()
): string {
  return new Intl.DateTimeFormat(intlLocale, botWaitTimeFormat(at, now)).format(at)
}

/** Every automation row in a phone chat: its trigger's mark, its name, what happened and when, on one
 *  line. A run that failed has a coloured mark; its details, with the one fix, open on tap. */
export function MobileAutomationRowFrame({
  mark,
  state,
  name,
  preview,
  timestamp,
  fix,
  fontScale,
  testID,
  details
}: {
  mark: AutomationRowMark
  /** It couldn't start, or couldn't finish. */
  state?: 'not-started' | 'unfinished'
  name: string
  /** What happened, such as "Created · Every day at 8:30 AM". */
  preview: string
  timestamp: number | null
  /** Under the details, e.g. Send again. */
  fix?: { label: string; onPress: () => void; pending?: boolean } | null
  fontScale: number
  testID?: string
  /** What the row opens, in a sheet; none leaves it still. */
  details?: ReactNode
}): React.JSX.Element {
  const colors = useMobileColors()
  const sheet = useMobileNativeChatDetailsSheet()
  const time = useMobileNativeChatMessageTimeLabel(timestamp, true)
  const opens = details !== undefined && details !== null && details !== false
  return (
    <>
      <MobileNativeChatNotificationRow
        leading={
          state ? (
            <CircleAlert
              size={NOTIFICATION_MARK}
              strokeWidth={2}
              color={state === 'not-started' ? colors.statusRed : colors.statusAmberText}
            />
          ) : (
            <MobileAutomationMark mark={mark} />
          )
        }
        title={name}
        preview={preview}
        onPress={opens ? sheet.show : undefined}
        fontScale={fontScale}
        testID={testID}
      />
      {opens ? (
        <MobileNativeChatDetailsSheet
          sheet={sheet}
          title={name}
          subtitle={[preview, time?.short].filter(Boolean).join(' · ')}
        >
          {details}
          {fix ? <MobileNativeChatSheetButton {...fix} /> : null}
        </MobileNativeChatDetailsSheet>
      ) : null}
    </>
  )
}
