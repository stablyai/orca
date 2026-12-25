import { Fragment, useMemo, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { Bot, Brain, ListTodo, Notebook, Send, Wrench, Zap } from 'lucide-react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { agentMessagePrimarySender } from '../../../../../../src/shared/agent-session/view/messages/agent-message-presentation'
import {
  nativeChatBotUpdateLine,
  type NativeChatBotUpdateMark
} from '../../../../../../src/shared/native-chat/transcript/bot-chat/native-chat-bot-update-line'
import { SectionHeader } from '../../../../components/list/ListGroup'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { isUnfinishedRun, type MobileBotUpdateGroup } from '../projection/mobile-bot-update-groups'
import { mobileBotUpdateSummary } from '../projection/mobile-bot-update-summary'
import { MobileAgentMessageSenderMark } from '../agent-messages/MobileAgentMessageSenderMark'
import { useMobileAgentMessageView } from '../agent-messages/mobile-agent-message-context'
import { MAIL_TILE_LOGO } from '../agent-messages/MobileAgentMailRow'
import { MobileAutomationMark } from '../MobileAutomationMark'
import {
  MobileNativeChatListedTimeContext,
  MobileNativeChatNotificationRow
} from '../kit/MobileNativeChatNotificationRow'
import { MobileNativeChatEventSheet } from './MobileNativeChatEventSheet'
import { MobileBotRunsSheet } from './MobileBotRunsSheet'
import { useMobileNativeChatMessageTimeLabel } from './MobileNativeChatMessageTime'
import { useMobileMessageTime, type MobileMessageTime } from './use-mobile-message-time'

const icons: Record<NativeChatBotUpdateMark, typeof Bot> = {
  agent: Bot,
  automation: Zap,
  item: ListTodo,
  request: Send,
  memory: Brain,
  context: Notebook,
  tool: Wrench
}

/** The group's one glyph: what its updates have in common, else the newest one's. */
function leadMark(group: MobileBotUpdateGroup, t: Translate): NativeChatBotUpdateMark {
  const marks = new Set(group.updates.map((row) => nativeChatBotUpdateLine(row, t).mark))
  return marks.size === 1 ? [...marks][0]! : nativeChatBotUpdateLine(group.updates.at(-1)!, t).mark
}

function UpdateMark({ row, mark }: { row: NativeChatMessage; mark: NativeChatBotUpdateMark }) {
  const colors = useMobileColors()
  const sender = mark === 'agent' && row.from ? agentMessagePrimarySender(row.from) : undefined
  const view = useMobileAgentMessageView(sender, sender ? row.agentStartDispatchId : undefined)
  if (sender) {
    return (
      <MobileAgentMessageSenderMark
        agentType={view.agentType}
        sender={sender}
        dispatchId={row.agentStartDispatchId}
      />
    )
  }
  const Icon = icons[mark]
  return <Icon size={MAIL_TILE_LOGO} color={colors.textMuted} strokeWidth={2} />
}

/** Updates that arrived together, on one line: who they came from, how many, and whether
 *  any run didn't finish. Tapping opens them in a sheet, so the chat never grows under the reader. */
export function MobileBotUpdateGroupRow({
  group,
  renderMember,
  fontScale
}: {
  group: MobileBotUpdateGroup
  /** A member as the chat draws it, without the group's time. */
  renderMember: (row: NativeChatMessage) => ReactNode
  fontScale: number
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const [open, setOpen] = useState(false)
  const newest = group.updates.at(-1)!
  const since = useMobileNativeChatMessageTimeLabel(group.updates[0]?.timestamp, true)
  const time = useMobileNativeChatMessageTimeLabel(newest.timestamp, true)
  const summary = mobileBotUpdateSummary(group, t)
  const line =
    summary.kind === 'automation'
      ? {
          leading: <MobileAutomationMark mark={summary.mark} />,
          title: summary.name,
          preview: t('components.native-chat.botFold.ranTimes', 'Ran {{count}} times', {
            count: summary.runs
          })
        }
      : summary.kind === 'agent'
        ? {
            leading: <UpdateMark row={newest} mark="agent" />,
            title: summary.name,
            preview: t('components.native-chat.botFold.messages', '{{count}} messages', {
              count: summary.count
            })
          }
        : {
            leading: <UpdateMark row={newest} mark={leadMark(group, t)} />,
            title: t('components.native-chat.botFold.count', '{{count}} updates', {
              count: summary.count
            })
          }
  const warning =
    summary.kind !== 'agent' && summary.unfinished > 0
      ? t('components.native-chat.botFold.didNotFinish', "{{count}} didn't finish", {
          count: summary.unfinished
        })
      : null
  return (
    <View style={styles.row}>
      <MobileNativeChatNotificationRow
        {...line}
        warning={warning}
        onPress={() => setOpen(true)}
        accessibilityLabel={[line.title, line.preview, warning, since?.full, time?.full]
          .filter(Boolean)
          .join(', ')}
        fontScale={fontScale}
        testID="bot-update-group"
      />
      {open && summary.kind === 'automation' ? (
        <MobileBotRunsSheet
          group={group}
          name={summary.name}
          renderMember={renderMember}
          onClose={() => setOpen(false)}
          fontScale={fontScale}
        />
      ) : open ? (
        <MobileBotUpdateSheet
          updates={group.updates}
          title={line.title}
          renderMember={renderMember}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </View>
  )
}

/** Every update in the group, by day, in a sheet that scrolls, so a long group never fills the chat. */
function MobileBotUpdateSheet({
  updates,
  title,
  renderMember,
  onClose
}: {
  updates: readonly NativeChatMessage[]
  title: string
  renderMember: (row: NativeChatMessage) => ReactNode
  onClose: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const time = useMobileMessageTime()
  const [visible, setVisible] = useState(true)
  const days = dayLabels(updates, time)
  return (
    <MobileNativeChatEventSheet
      visible={visible}
      onClose={() => setVisible(false)}
      onAfterClose={onClose}
      title={title}
    >
      <View style={styles.list}>
        {updates.map((row, index) => {
          const day = days.get(row.id)
          return (
            <Fragment key={row.id}>
              {day ? (
                <SectionHeader title={day} accessibilityLabel={day} first={index === 0} />
              ) : null}
              <ListedUpdate at={row.timestamp} failed={isUnfinishedRun(row)} time={time}>
                {renderMember(row)}
              </ListedUpdate>
            </Fragment>
          )
        })}
      </View>
    </MobileNativeChatEventSheet>
  )
}

/** By the id of each update that opens a day. */
function dayLabels(
  updates: readonly NativeChatMessage[],
  time: MobileMessageTime
): ReadonlyMap<string, string> {
  const labels = new Map<string, string>()
  let last = ''
  for (const { id, timestamp } of updates) {
    if (timestamp === null) {
      continue
    }
    const day = new Date(timestamp).toDateString()
    if (day !== last) {
      labels.set(id, time.day(timestamp))
      last = day
    }
  }
  return labels
}

function ListedUpdate({
  at,
  failed,
  time,
  children
}: {
  at: number | null
  failed: boolean
  time: MobileMessageTime
  children: ReactNode
}) {
  // Kept, so a reply streaming behind the sheet redraws no row.
  const listed = useMemo(
    () => ({
      short: at === null ? '' : time.clock(at),
      full: at === null ? '' : time.full(at),
      failed
    }),
    [at, failed, time]
  )
  return (
    <MobileNativeChatListedTimeContext value={listed}>{children}</MobileNativeChatListedTimeContext>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  row: { paddingHorizontal: spacing.lg },
  // Drops the body's 16 pt edge, which rows bring too, and 4 more: marks and times then line up with the close glyph.
  list: { marginHorizontal: -(spacing.lg + spacing.xs) }
}))
