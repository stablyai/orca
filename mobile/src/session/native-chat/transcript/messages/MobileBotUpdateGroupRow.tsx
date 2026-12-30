import { useMemo, useState, type ReactNode } from 'react'
import { ScrollView, Text, useWindowDimensions, View } from 'react-native'
import { Bot, Brain, ListTodo, Notebook, Send, Wrench, Zap } from 'lucide-react-native'
import type { SentPostMark } from '../../../../../../src/shared/automations/automation-chat-row'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { agentMessagePrimarySender } from '../../../../../../src/shared/agent-session/view/messages/agent-message-presentation'
import {
  nativeChatBotUpdateLine,
  type NativeChatBotUpdateMark
} from '../../../../../../src/shared/native-chat/transcript/bot-chat/native-chat-bot-update-line'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { useWindowSafeAreaInsets } from '../../../../layout/side-safe-area'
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
import { MobileNativeChatSheetLinks } from '../message-actions/MobileNativeChatSheetLinks'
import { MobileBotRunsSheet } from './MobileBotRunsSheet'
import { useMobileNativeChatMessageTimeLabel } from './MobileNativeChatMessageTime'
import { chatMetaType } from './mobile-native-chat-message-styles'
import { useMobileMessageTime, type MobileMessageTime } from './use-mobile-message-time'

const icons: Record<Exclude<NativeChatBotUpdateMark, SentPostMark>, typeof Bot> = {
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
  if (mark === 'slack' || mark === 'telegram' || mark === 'lark' || mark === 'imessage') {
    return <MobileAutomationMark mark={mark} />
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
            leading: <UpdateMark row={newest} mark={leadMark(group, t)} />,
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
          subtitle={line.preview}
          renderMember={renderMember}
          onClose={() => setOpen(false)}
          fontScale={fontScale}
        />
      ) : null}
    </View>
  )
}

/** The drawer's margins and handle (57) and its fixed header (52). */
const SHEET_CHROME = 109
/** A day label and a row, on a screen too short for more. */
const MIN_LIST_HEIGHT = 120

/** Every update in the group, by day, in a sheet that scrolls, so a long group never fills the chat. */
function MobileBotUpdateSheet({
  updates,
  title,
  subtitle,
  renderMember,
  onClose,
  fontScale
}: {
  updates: readonly NativeChatMessage[]
  title: string
  subtitle?: string
  renderMember: (row: NativeChatMessage) => ReactNode
  onClose: () => void
  fontScale: number
}) {
  const styles = useThemedStyles(stylesSheet)
  const time = useMobileMessageTime()
  const { height } = useWindowDimensions()
  const insets = useWindowSafeAreaInsets()
  // Only the list may scroll: if the drawer did too, it would carry the stuck day label away.
  const room = height - insets.top - insets.bottom - SHEET_CHROME
  const [visible, setVisible] = useState(true)
  const close = () => setVisible(false)
  // One flat list: only the scroll view's own children can stick, and a null among them shifts the web's count.
  const list: ReactNode[] = []
  const dayIndices: number[] = []
  let lastDay = ''
  for (const row of updates) {
    const date = new Date(row.timestamp ?? Number.NaN)
    const day = Number.isNaN(date.getTime()) ? lastDay : date.toDateString()
    if (day !== lastDay) {
      lastDay = day
      dayIndices.push(list.length)
      list.push(
        <View key={`day-${row.id}`} style={[styles.day, list.length === 0 && styles.firstDay]}>
          <Text accessibilityRole="header" style={[styles.dayLabel, chatMetaType(fontScale)]}>
            {time.day(date.getTime())}
          </Text>
        </View>
      )
    }
    list.push(
      <ListedUpdate key={row.id} at={row.timestamp} failed={isUnfinishedRun(row)} time={time}>
        {renderMember(row)}
      </ListedUpdate>
    )
  }
  return (
    <MobileNativeChatSheetLinks onClose={close}>
      <BottomDrawer visible={visible} onClose={close} onAfterClose={onClose}>
        <SheetHeader title={title} subtitle={subtitle} onClose={close} />
        <ScrollView
          style={[styles.scroll, { maxHeight: Math.max(MIN_LIST_HEIGHT, Math.min(520, room)) }]}
          contentContainerStyle={styles.list}
          stickyHeaderIndices={dayIndices}
        >
          {list}
        </ScrollView>
      </BottomDrawer>
    </MobileNativeChatSheetLinks>
  )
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
  const short = at === null ? '' : time.clock(at)
  const full = at === null ? '' : time.full(at)
  // Kept by its words, so a reply streaming behind the sheet redraws no row.
  const listed = useMemo(() => ({ short, full, failed }), [short, full, failed])
  return (
    <MobileNativeChatListedTimeContext value={listed}>{children}</MobileNativeChatListedTimeContext>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: { paddingHorizontal: spacing.lg },
  // Rows bring 16 pt; 4 less at the sheet's edge lines marks and times up with the close glyph.
  scroll: { marginHorizontal: -spacing.xs },
  list: { paddingBottom: spacing.xl },
  // Opaque: rows pass under it while it sticks.
  day: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.xsm,
    backgroundColor: colors.sheetSurface
  },
  firstDay: { paddingTop: spacing.xs },
  dayLabel: { color: colors.textSecondary, fontWeight: '500' }
}))
