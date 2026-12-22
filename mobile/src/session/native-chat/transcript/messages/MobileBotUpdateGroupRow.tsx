import { useState, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import {
  Bot,
  Brain,
  ChevronRight,
  ListTodo,
  Notebook,
  Send,
  Wrench,
  Zap
} from 'lucide-react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { agentMessagePrimarySender } from '../../../../../../src/shared/agent-session/view/messages/agent-message-presentation'
import {
  nativeChatBotUpdateLine,
  type NativeChatBotUpdateMark
} from '../../../../../../src/shared/native-chat/transcript/bot-chat/native-chat-bot-update-line'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import type { MobileBotUpdateGroup } from '../projection/mobile-bot-update-groups'
import { mobileBotUpdateSummary } from '../projection/mobile-bot-update-summary'
import { MobileAgentMessageSenderMark } from '../agent-messages/MobileAgentMessageSenderMark'
import { useMobileAgentMessageView } from '../agent-messages/mobile-agent-message-context'
import { MAIL_TILE_LOGO } from '../agent-messages/MobileAgentMailRow'
import { MobileAutomationMark } from '../MobileAutomationMark'
import { MobileAutomationStateBadge } from '../MobileAutomationRowFrame'
import { MobileNativeChatEventSheet } from './MobileNativeChatEventSheet'
import { MobileBotRunsSheet } from './MobileBotRunsSheet'
import { useMobileNativeChatMessageTimeLabel } from './MobileNativeChatMessageTime'
import { MOBILE_NATIVE_CHAT_ACTIVITY_ROW_GAP } from './mobile-native-chat-activity-join'
import {
  chatMetaType,
  chatRowType,
  TRANSCRIPT_CHEVRON_SIZE,
  TRANSCRIPT_GLYPH_SLOT,
  TRANSCRIPT_TEXT_INDENT
} from './mobile-native-chat-message-styles'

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
  return marks.size === 1
    ? [...marks][0]!
    : nativeChatBotUpdateLine(group.updates[group.updates.length - 1]!, t).mark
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

/** Updates that arrived together, as one notification row: who they came from, how many, and whether
 *  any run didn't finish. Tapping opens them in a sheet, so the chat never grows under the reader. */
export function MobileBotUpdateGroupRow({
  group,
  renderMember,
  fontScale
}: {
  group: MobileBotUpdateGroup
  /** A member as the chat draws it, for a sheet of updates that aren't an automation's runs. */
  renderMember: (row: NativeChatMessage) => ReactNode
  fontScale: number
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const [open, setOpen] = useState(false)
  const newest = group.updates[group.updates.length - 1]!
  const since = useMobileNativeChatMessageTimeLabel(group.updates[0]?.timestamp, true)
  const time = useMobileNativeChatMessageTimeLabel(newest.timestamp, true)
  const summary = mobileBotUpdateSummary(group, t)
  const runs = (count: number) =>
    t('components.native-chat.botFold.runs', '{{count}} runs', {
      count,
      defaultValue_one: '{{count}} run'
    })
  // The newest one's time tells two groups from one source apart, e.g. runs either side of a question.
  const withTime = (count: string) => (time ? `${count} · ${time.short}` : count)
  const unfinished =
    summary.kind === 'automation' && summary.unfinished > 0
      ? t('components.native-chat.botFold.didNotFinish', "{{count}} didn't finish", {
          count: summary.unfinished
        })
      : null
  const row =
    summary.kind === 'automation'
      ? {
          leading: (
            <View>
              <MobileAutomationMark mark={summary.mark} />
              <MobileAutomationStateBadge state={summary.unfinished > 0 ? 'unfinished' : 'ran'} />
            </View>
          ),
          title: summary.name,
          trailing: unfinished ? (time?.short ?? null) : withTime(runs(summary.runs))
        }
      : summary.kind === 'agent'
        ? {
            leading: <UpdateMark row={newest} mark="agent" />,
            title: summary.name,
            trailing: withTime(
              t('components.native-chat.botFold.messages', '{{count}} messages', {
                count: summary.count
              })
            )
          }
        : {
            leading: <UpdateMark row={newest} mark={leadMark(group, t)} />,
            title: t('components.native-chat.botFold.count', '{{count}} updates', {
              count: summary.count
            }),
            trailing: time?.short ?? null
          }
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[row.title, unfinished, row.trailing, since?.full]
          .filter(Boolean)
          .join(', ')}
        onPress={() => setOpen(true)}
        style={({ pressed }) => [styles.row, pressed && pressedStyle]}
        testID="bot-update-group"
      >
        <View style={styles.glyph}>{row.leading}</View>
        <Text numberOfLines={1} style={[styles.title, chatRowType(fontScale)]}>
          {row.title}
        </Text>
        <View style={styles.spacer} />
        {unfinished ? (
          <Text style={[styles.trailing, styles.unfinished, chatMetaType(fontScale)]}>
            {unfinished}
          </Text>
        ) : null}
        {row.trailing ? (
          <Text style={[styles.trailing, chatMetaType(fontScale)]}>{row.trailing}</Text>
        ) : null}
        <ChevronRight size={TRANSCRIPT_CHEVRON_SIZE * fontScale} color={colors.textMuted} />
      </Pressable>
      {open && summary.kind === 'automation' ? (
        <MobileBotRunsSheet
          group={group}
          name={summary.name}
          onClose={() => setOpen(false)}
          fontScale={fontScale}
        />
      ) : open ? (
        <MobileBotUpdateSheet group={group} title={row.title} onClose={() => setOpen(false)}>
          {group.updates.map((member) => (
            <View key={member.id}>{renderMember(member)}</View>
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
  const time = useMobileNativeChatMessageTimeLabel(group.updates[0]?.timestamp, true)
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
      <View style={{ marginHorizontal: -spacing.lg, gap: spacing.xs }}>{children}</View>
    </MobileNativeChatEventSheet>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    paddingHorizontal: spacing.lg,
    // A 44 pt target that still lays out on the rows' 32 pt pitch.
    paddingVertical: MOBILE_NATIVE_CHAT_ACTIVITY_ROW_GAP / 2 + spacing.xsm,
    marginVertical: -spacing.xsm,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: TRANSCRIPT_TEXT_INDENT - TRANSCRIPT_GLYPH_SLOT
  },
  // The transcript's glyph slot, so the title starts on every row's text column.
  glyph: { width: TRANSCRIPT_GLYPH_SLOT, alignItems: 'center' },
  title: { flexShrink: 1, color: colors.textPrimary, fontWeight: '500' },
  spacer: { flex: 1, minWidth: spacing.sm },
  trailing: { flexShrink: 0, fontVariant: ['tabular-nums'], color: colors.textMuted },
  unfinished: { color: colors.statusAmberText }
}))
