// The Bots list's tree rows under a bot, as the desktop sidebar draws them: a chat (its icon badged with its state,
// title, time or live counts, fold chevron), its workers as one line each, and their paging.
import { memo } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronDown, ChevronRight, ListChecks, MessageSquare } from 'lucide-react-native'
import { pressFoldableRow } from '../../../src/shared/bots/bot-row-press'
import {
  BOT_WORKSPACE_LINE_LOGO,
  botWorkspaceLineAgent
} from '../../../src/shared/bots/bot-sidebar-workspaces'
import { chatFoldSummary } from '../../../src/shared/bots/bot-chat-tree'
import { botSidebarWorkerPagingLabel } from '../../../src/shared/bots/bot-sidebar-tree'
import type { WorktreeStatus } from '../../../src/shared/worktree/row-display/worktree-status-rollup'
import { AgentSpinner } from '../agents/presentation/AgentSpinner'
import { BotLineAgentLogos } from '../worktree/row-presentation/BotLineAgentLogos'
import { BotLineAgentMore } from '../worktree/row-presentation/BotLineAgentMore'
import { HostContextPill } from '../worktree/row-presentation/HostContextPill'
import { useNow } from '../hooks/use-now'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { MotionView } from '../components/motion/css-transition'
import { pressFeedbackStyle } from '../components/controls/press-feedback'
import { useReduceMotion } from '../platform/accessibility/use-reduced-motion'
import { triggerMediumImpact } from '../platform/haptics/haptics'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { agentDotState, formatTimeAgo } from '../worktree/agent-lineage/agent-row-display'
import { areStructurallyEqual } from '../worktree/catalog/structural-equality'
import type { Worktree, WorktreeRowView } from '../worktree/workspace-list/workspace-list-types'
import { setBotChatFold } from './bot-chat-fold-store'
import { setBotChatSteps } from './bot-chat-steps-store'
import type {
  MobileBotChatLineFacts,
  MobileBotChatPagingFacts,
  MobileBotChatRowFacts
} from './host-bot-row-facts'
import { ChatBadgedIcon, useMobileBotChatLabel } from './MobileBotChatLeading'
import { MobileBotTextButton } from './MobileBotTextButton'
import { chatPaneKey } from '../../../src/shared/agent-session/view/chat-pane-address'
import type { BotGroupFoldChild } from './bot-group-fold-rows'
import { MobileBotNeedsYouCount } from './MobileBotRowBadges'

// The chat's icon sits centred under the bot's 32 pt avatar and its title starts where the bot's
// does; a worker's status under the chat's title, each child one step further in.
const AVATAR = 32
const LINE_INDENT = spacing.lg + AVATAR + spacing.md
const DEPTH_STEP = 24

export function MobileBotGroupChildRow({
  child,
  dimmed,
  disabled,
  onPress
}: {
  child: BotGroupFoldChild
  dimmed?: boolean
  disabled?: boolean
  onPress: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const reduceMotion = useReduceMotion()
  const items = child.kind === 'items'
  const Icon = items ? ListChecks : MessageSquare
  const title = items
    ? t('session.header.items', 'Items')
    : child.title?.trim() || t('bots.groups.newThreadTab', 'New thread')
  const count = items && !dimmed ? (child.needsYou ?? 0) : 0
  return (
    <Pressable disabled={disabled} onPress={onPress} accessibilityRole="button">
      {({ pressed }) => (
        <MotionView
          style={[
            styles.chatMain,
            styles.chatMainFull,
            styles.groupChild,
            pressFeedbackStyle('row', pressed, { fill: colors.translucentFill, reduceMotion })
          ]}
        >
          <View style={styles.chatSlot}>
            <Icon size={16} color={colors.textMuted} />
          </View>
          <Text style={[styles.title, dimmed && styles.titleDimmed]} numberOfLines={1}>
            {title}
          </Text>
          {count > 0 ? <MobileBotNeedsYouCount count={count} /> : null}
        </MotionView>
      )}
    </Pressable>
  )
}

function ChatRowComponent({
  home,
  facts,
  dimmed,
  isReadOnly,
  onOpen
}: {
  home: Worktree
  facts: MobileBotChatRowFacts
  dimmed: boolean
  isReadOnly: boolean
  /** Opens the bot's home with this chat's tab in front. */
  onOpen: (home: Worktree, paneKey: string) => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const reduceMotion = useReduceMotion()
  const { chat, foldable, open, trailing } = facts
  const now = useNow(30_000, trailing?.kind === 'time')
  const title = chat.origin === 'home' ? t('bots.chats.home', 'Home Chat') : chat.title
  const label = useMobileBotChatLabel(chat, title)
  const text =
    trailing?.kind === 'summary'
      ? chatFoldSummary(t, trailing.counts)
      : trailing?.kind === 'time'
        ? formatTimeAgo(trailing.at, now, t)
        : null
  const toggle = foldable
    ? () => setBotChatFold(facts.hostKey, facts.botId, chat.chatId, open ? 'folded' : 'open')
    : null
  const summaryInFold = Boolean(toggle && trailing?.kind === 'summary' && text)
  const foldLabel = open
    ? t('bots.chats.fold', 'Fold {{name}}', { name: title })
    : t('bots.chats.unfold', 'Unfold {{name}}', { name: title })
  // The phone's chat covers the list, so no row is ever the open one here: tapping the row opens
  // the chat, and tapping the fold control (its running summary and chevron) toggles its workers.
  const press = () =>
    pressFoldableRow(
      {
        active: false,
        folded: foldable && !open,
        open: () => onOpen(home, chatPaneKey(chat.chatId)),
        toggle: null
      },
      { detail: 1 }
    )
  return (
    <View style={styles.chatRow}>
      <Pressable
        style={styles.chatPress}
        disabled={isReadOnly}
        onPress={press}
        accessibilityRole="button"
        accessibilityLabel={[label, summaryInFold ? null : text].filter(Boolean).join(', ')}
      >
        {({ pressed }) => (
          <MotionView
            style={[
              styles.chatMain,
              !toggle && styles.chatMainFull,
              pressFeedbackStyle('row', pressed, { fill: colors.translucentFill, reduceMotion })
            ]}
          >
            <View style={styles.chatSlot}>
              <ChatBadgedIcon chat={chat} />
            </View>
            <Text
              style={[styles.title, chat.unread && styles.unread, dimmed && styles.titleDimmed]}
              numberOfLines={1}
            >
              {title}
            </Text>
            {text && !summaryInFold ? (
              <Text style={styles.trailing} numberOfLines={1}>
                {text}
              </Text>
            ) : null}
          </MotionView>
        )}
      </Pressable>
      {toggle ? (
        <Pressable
          style={[styles.foldPress, summaryInFold && styles.foldToggleSummary]}
          disabled={isReadOnly}
          onPress={toggle}
          accessibilityRole="button"
          accessibilityLabel={summaryInFold && text ? `${foldLabel}, ${text}` : foldLabel}
          accessibilityState={{ expanded: open }}
          aria-expanded={open}
        >
          {({ pressed }) => (
            <MotionView
              style={[
                styles.foldToggle,
                pressFeedbackStyle('row', pressed, { fill: colors.translucentFill, reduceMotion })
              ]}
            >
              {summaryInFold ? (
                <Text style={styles.foldSummary} numberOfLines={1}>
                  {text}
                </Text>
              ) : null}
              {open ? (
                <ChevronDown size={14} color={colors.textMuted} />
              ) : (
                <ChevronRight size={14} color={colors.textMuted} />
              )}
            </MotionView>
          )}
        </Pressable>
      ) : null}
    </View>
  )
}

export const MobileBotChatRow = memo(ChatRowComponent, areStructurallyEqual)

function PagingRowComponent({
  facts
}: {
  facts: MobileBotChatPagingFacts
  /** Under a paused bot; its text buttons look the same either way. */
  dimmed: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { paging, steps, stepsKey } = facts
  return (
    <View style={styles.paging}>
      {paging ? (
        <MobileBotTextButton
          label={botSidebarWorkerPagingLabel(t, paging)}
          onPress={() => setBotChatSteps(stepsKey, steps + 1)}
        />
      ) : null}
      {paging && steps > 0 ? <Text style={styles.pagingDot}>·</Text> : null}
      {steps > 0 ? (
        <MobileBotTextButton
          label={t('bots.chats.showFewer', 'Show fewer')}
          onPress={() => setBotChatSteps(stepsKey, 0)}
        />
      ) : null}
    </View>
  )
}

export const MobileBotChatPaging = memo(PagingRowComponent, areStructurallyEqual)

function LineNote({ note }: { note: MobileBotChatLineFacts['note'] }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  if (!note) {
    return null
  }
  const text =
    note === 'handed-over'
      ? t('bots.chats.handedOverInline', 'handed over')
      : t('bots.chats.fromClosedChatInline', 'from closed chat')
  return <Text style={styles.note}>{` · ${text}`}</Text>
}

function WorkerLineComponent({
  item,
  view,
  facts,
  status,
  isReadOnly,
  onPress,
  onLongPress
}: {
  item: Worktree
  view: WorktreeRowView
  facts: MobileBotChatLineFacts
  status: WorktreeStatus | null
  isReadOnly: boolean
  onPress: (item: Worktree) => void
  onLongPress?: (item: Worktree) => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const now = useNow(30_000, true)
  const reduceMotion = useReduceMotion()
  // One logo says who works there, as on the desktop's compact line.
  const agent = botWorkspaceLineAgent(
    (item.agents ?? []).map((row) => ({
      agentType: row.agentType,
      subagent: false,
      state: agentDotState(row, now)
    }))
  )
  return (
    <Pressable
      style={item.isActive ? styles.active : undefined}
      disabled={isReadOnly}
      onPress={() => onPress(item)}
      onLongPress={
        onLongPress
          ? () => {
              triggerMediumImpact()
              onLongPress(item)
            }
          : undefined
      }
      delayLongPress={400}
    >
      {({ pressed }) => (
        <MotionView
          style={[
            styles.line,
            { paddingLeft: LINE_INDENT + (facts.depth - 1) * DEPTH_STEP },
            pressFeedbackStyle('row', pressed, { fill: colors.translucentFill, reduceMotion })
          ]}
        >
          <View style={styles.slot}>
            <AgentSpinner status={status ?? 'inactive'} workingMode={item.workingMode} />
          </View>
          {agent ? (
            <BotLineAgentLogos
              agent={agent}
              ringColor={item.isActive ? colors.bgPanel : colors.bgBase}
            />
          ) : (
            // Keeps the name in line with its siblings' when nobody works there.
            <View style={styles.noLogo} />
          )}
          {agent && agent.others > 0 ? (
            <BotLineAgentMore others={agent.others} needsYou={agent.othersNeedYou} />
          ) : null}
          <Text
            style={[styles.title, item.unread && styles.unread, view.dimmed && styles.titleDimmed]}
            numberOfLines={1}
          >
            {item.displayName || item.repo}
            <LineNote note={facts.note} />
          </Text>
          {view.hostContextLabel ? (
            <View style={styles.pill}>
              <HostContextPill
                hostId={view.hostContextHostId ?? item.hostId}
                label={view.hostContextLabel}
                healthLabel={view.hostContextHealthLabel}
              />
            </View>
          ) : null}
        </MotionView>
      )}
    </Pressable>
  )
}

export const MobileBotWorkerLine = memo(WorkerLineComponent, areStructurallyEqual)

const stylesSheet = themedStyleSheet((colors) => ({
  // The bot row's grid: its padding, the avatar's column and its gap.
  chatRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44
  },
  chatPress: { flex: 1, minWidth: 0 },
  chatMain: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 44,
    paddingLeft: spacing.lg
  },
  chatMainFull: { paddingRight: spacing.lg },
  groupChild: { paddingLeft: spacing.lg + spacing.md },
  chatSlot: { width: AVATAR, alignItems: 'center', justifyContent: 'center' },
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 44,
    paddingRight: spacing.lg
  },
  slot: { width: 16, height: 16, alignItems: 'center', justifyContent: 'center' },
  // The bot row's title, read or not; unread is the weight alone.
  title: { ...type.rowTitle, flex: 1, minWidth: 0, fontWeight: '500', color: colors.textPrimary },
  unread: { fontWeight: '600' },
  // Under a paused bot: greyer at full opacity.
  titleDimmed: { color: colors.textSecondary },
  note: { color: colors.textMuted, fontWeight: '400' },
  // The bot row's age type, so a list's times share one size and edge.
  trailing: { ...type.meta, color: colors.textMuted, flexShrink: 0, maxWidth: '46%' },
  foldPress: { flexShrink: 0 },
  foldToggle: {
    minWidth: 44,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: spacing.xs,
    paddingLeft: spacing.sm,
    paddingRight: spacing.lg
  },
  foldToggleSummary: { maxWidth: '58%' },
  foldSummary: { ...type.meta, color: colors.textMuted, flexShrink: 1 },
  pagingDot: { ...type.meta, color: colors.textMuted },
  pill: { flexShrink: 0, maxWidth: '40%' },
  noLogo: { width: BOT_WORKSPACE_LINE_LOGO.size },
  paging: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 44,
    paddingLeft: LINE_INDENT + DEPTH_STEP,
    paddingRight: spacing.lg
  },
  active: { backgroundColor: colors.bgPanel }
}))
