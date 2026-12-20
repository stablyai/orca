import { useState, type ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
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
import { pressedStyle, radii, spacing } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import type { MobileBotUpdateGroup } from '../projection/mobile-bot-update-groups'
import { MobileAgentMessageSenderMark } from '../agent-messages/MobileAgentMessageSenderMark'
import { useMobileAgentMessageView } from '../agent-messages/mobile-agent-message-context'
import { MAIL_TILE_LOGO } from '../agent-messages/MobileAgentMailRow'
import {
  chatMetaType,
  chatRowType,
  TRANSCRIPT_CHEVRON_SIZE,
  TRANSCRIPT_GLYPH_SLOT,
  TRANSCRIPT_TEXT_INDENT
} from './mobile-native-chat-message-styles'
import { MobileNativeChatEventSheet } from './MobileNativeChatEventSheet'
import { MOBILE_NATIVE_CHAT_ACTIVITY_ROW_GAP } from './mobile-native-chat-activity-join'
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

/** The card's inner edge; member rows bring the transcript's own 16 pt. */
const CARD_INSET = spacing.md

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

/** Updates that arrived together. Folded: their senders' marks, the count and when they started.
 *  Opened: the card's small header; tapping either folds or opens the group. */
export function MobileBotUpdateGroupRow({
  group,
  open,
  onToggle,
  fontScale
}: {
  group: MobileBotUpdateGroup
  open: boolean
  onToggle: () => void
  fontScale: number
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const time = useMobileNativeChatMessageTimeLabel(group.updates[0]?.timestamp, true)
  const count = group.updates.reduce((n, row) => n + 1 + (row.mergedEvents?.length ?? 0), 0)
  const label = t('components.native-chat.botFold.count', '{{count}} updates', { count })
  const since = time
    ? t('components.native-chat.botFold.since', 'since {{time}}', { time: time.short })
    : null
  const meta = chatMetaType(fontScale)
  const chevron = (
    <View style={open ? styles.open : undefined}>
      <ChevronRight size={TRANSCRIPT_CHEVRON_SIZE * fontScale} color={colors.textMuted} />
    </View>
  )
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      accessibilityLabel={[
        label,
        time && t('components.native-chat.botFold.since', 'since {{time}}', { time: time.full })
      ]
        .filter(Boolean)
        .join(', ')}
      onPress={onToggle}
      style={({ pressed }) => [open ? styles.cardHeader : styles.header, pressed && pressedStyle]}
    >
      {open ? (
        <Text numberOfLines={1} style={[styles.caps, { fontSize: 12 * fontScale }]}>
          {label}
        </Text>
      ) : (
        <>
          <View style={styles.glyph}>
            <UpdateMark row={group.updates[group.updates.length - 1]!} mark={leadMark(group, t)} />
          </View>
          <Text numberOfLines={1} style={[styles.title, chatRowType(fontScale)]}>
            {label}
          </Text>
        </>
      )}
      <View style={styles.spacer} />
      {since ? <Text style={[styles.time, meta]}>{since}</Text> : null}
      {chevron}
    </Pressable>
  )
}

/** One member's slice of the opened group's card: sides, plus the top on the first and the bottom on
 *  the last, so members stay separate list rows. */
export function MobileBotUpdateCardSegment({
  first,
  last,
  all,
  onShowAll,
  sheet,
  fontScale,
  children
}: {
  first: boolean
  last: boolean
  /** Every member's count when the card shows only the newest, for its "Show all"; 0 draws none. */
  all: number
  onShowAll: () => void
  /** The sheet with every member, mounted while it shows. */
  sheet: ReactNode
  fontScale: number
  children: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View style={[styles.segment, first && styles.segmentFirst, last && styles.segmentLast]}>
      {first ? null : <View pointerEvents="none" style={styles.separator} />}
      <View style={styles.member}>{children}</View>
      {all > 0 ? (
        <Pressable
          accessibilityRole="button"
          onPress={onShowAll}
          style={({ pressed }) => [styles.more, pressed && pressedStyle]}
        >
          <Text style={[styles.moreText, chatMetaType(fontScale)]}>
            {t('components.native-chat.botFold.showAll', 'Show all {{count}}', { count: all })}
          </Text>
        </Pressable>
      ) : null}
      {sheet}
    </View>
  )
}

/** Every update in the group, in a sheet that scrolls, so a long group never fills the chat. */
export function MobileBotUpdateSheet({
  group,
  onClose,
  children
}: {
  group: MobileBotUpdateGroup
  onClose: () => void
  children: ReactNode
}) {
  const t = useMobileTranslation()
  const [visible, setVisible] = useState(true)
  const time = useMobileNativeChatMessageTimeLabel(group.updates[0]?.timestamp, true)
  const count = group.updates.reduce((n, row) => n + 1 + (row.mergedEvents?.length ?? 0), 0)
  return (
    <MobileNativeChatEventSheet
      visible={visible}
      onClose={() => setVisible(false)}
      onAfterClose={onClose}
      title={t('components.native-chat.botFold.count', '{{count}} updates', { count })}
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
  header: {
    paddingHorizontal: spacing.lg,
    // A 44 pt target that still lays out on the rows' 32 pt pitch.
    paddingVertical: MOBILE_NATIVE_CHAT_ACTIVITY_ROW_GAP / 2 + spacing.xsm,
    marginVertical: -spacing.xsm,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: TRANSCRIPT_TEXT_INDENT - TRANSCRIPT_GLYPH_SLOT
  },
  cardHeader: {
    minHeight: 40,
    paddingHorizontal: CARD_INSET,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs
  },
  caps: {
    flexShrink: 1,
    color: colors.textMuted,
    fontWeight: '600',
    letterSpacing: 0.4,
    textTransform: 'uppercase'
  },
  // The transcript's glyph slot, so the count starts on every row's text column.
  glyph: { width: TRANSCRIPT_GLYPH_SLOT, alignItems: 'center' },
  title: { flexShrink: 1, color: colors.textPrimary, fontWeight: '500' },
  spacer: { flex: 1, minWidth: spacing.sm },
  time: { flexShrink: 0, fontVariant: ['tabular-nums'], color: colors.textMuted },
  open: { transform: [{ rotate: '90deg' }] },
  segment: {
    marginHorizontal: spacing.lg,
    backgroundColor: colors.chatPanel,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle
  },
  segmentFirst: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopLeftRadius: radii.surface,
    borderTopRightRadius: radii.surface,
    // Its own room above: the list's gap is for one-line rows.
    marginTop: spacing.sm
  },
  segmentLast: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomLeftRadius: radii.surface,
    borderBottomRightRadius: radii.surface,
    paddingBottom: spacing.xs,
    marginBottom: spacing.sm
  },
  member: { marginHorizontal: CARD_INSET - spacing.lg },
  // Under the words, past the logo tile, as a notification list draws it.
  separator: {
    position: 'absolute',
    top: 0,
    left: CARD_INSET + TRANSCRIPT_TEXT_INDENT,
    right: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.separator
  },
  more: { minHeight: 40, paddingHorizontal: CARD_INSET, justifyContent: 'center' },
  moreText: { color: colors.textSecondary, fontWeight: '600' }
}))
