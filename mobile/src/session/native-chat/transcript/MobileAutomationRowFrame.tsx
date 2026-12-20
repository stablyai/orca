import type { ReactNode } from 'react'
import { Zap } from 'lucide-react-native'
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

/** A time automation wording names ("Runs once at Tue 12:05 AM"): with its day when not today, as
 *  on the desktop, so a short timer across midnight doesn't read as today. */
export function mobileAutomationWordingTime(at: number, now = Date.now()): string {
  return new Intl.DateTimeFormat(undefined, botWaitTimeFormat(at, now)).format(at)
}

/** Every automation row in a phone chat, read like a notification: its trigger's mark, its name, what
 *  happened and when. A run that couldn't start is a red card with its one fix. Both open the details. */
export function MobileAutomationRowFrame({
  mark,
  name,
  preview,
  timestamp,
  failure,
  fontScale,
  testID,
  details
}: {
  mark: AutomationRowMark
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
          leading={<MobileAutomationMark mark={mark} />}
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
