import { useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { Bot, Brain, ListTodo, Notebook, Send, Wrench, Zap } from 'lucide-react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { agentMessagePrimarySender } from '../../../../../../src/shared/agent-session/view/messages/agent-message-presentation'
import {
  nativeChatBotUpdateLine,
  type NativeChatBotUpdateMark
} from '../../../../../../src/shared/native-chat/transcript/bot-chat/native-chat-bot-update-line'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import type { MobileBotUpdateGroup } from '../projection/mobile-bot-update-groups'
import { mobileBotUpdateSummary } from '../projection/mobile-bot-update-summary'
import { MobileAgentMessageSenderMark } from '../agent-messages/MobileAgentMessageSenderMark'
import { useMobileAgentMessageView } from '../agent-messages/mobile-agent-message-context'
import { MAIL_TILE_LOGO } from '../agent-messages/MobileAgentMailRow'
import { MobileAutomationMark } from '../MobileAutomationMark'
import { MobileNativeChatNotificationRow } from '../kit/MobileNativeChatNotificationRow'
import { MobileNativeChatEventSheet } from './MobileNativeChatEventSheet'
import { MobileBotRunsSheet } from './MobileBotRunsSheet'
import { useMobileNativeChatMessageTimeLabel } from './MobileNativeChatMessageTime'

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
  /** A member as the chat draws it, for a sheet of updates that aren't an automation's runs. */
  renderMember: (row: NativeChatMessage, stamped: boolean) => ReactNode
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
          renderMember={(row) => renderMember(row, false)}
          onClose={() => setOpen(false)}
          fontScale={fontScale}
        />
      ) : open ? (
        <MobileBotUpdateSheet group={group} title={line.title} onClose={() => setOpen(false)}>
          {group.updates.map((member) => (
            <View key={member.id}>{renderMember(member, true)}</View>
          ))}
        </MobileBotUpdateSheet>
      ) : null}
    </View>
  )
}

/** Every update in the group, in a sheet that scrolls, so a long group never fills the chat. */
function MobileBotUpdateSheet({
  group,
  title,
  onClose,
  children
}: {
  group: MobileBotUpdateGroup
  title: string
  onClose: () => void
  children: ReactNode
}) {
  const t = useMobileTranslation()
  const [visible, setVisible] = useState(true)
  const time = useMobileNativeChatMessageTimeLabel(group.updates[0]?.timestamp, 'since')
  return (
    <MobileNativeChatEventSheet
      visible={visible}
      onClose={() => setVisible(false)}
      onAfterClose={onClose}
      title={title}
      subtitle={
        time
          ? t('components.native-chat.botFold.since', 'since {{time}}', { time: time.short })
          : undefined
      }
    >
      {/* Rows bring the transcript's own 16 pt edge; the sheet's is already there. */}
      <View style={{ marginHorizontal: -spacing.lg, gap: spacing.md }}>{children}</View>
    </MobileNativeChatEventSheet>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  row: { paddingHorizontal: spacing.lg }
}))
