// The Bots list's tree rows under a bot, as the desktop sidebar draws them: a chat (its icon badged with its state,
// title, time or live counts, fold chevron), its workers as one line each, and their paging.
import { memo } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react-native'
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
import { triggerMediumImpact } from '../platform/haptics/haptics'
import { Text } from '../ui/components/Text'
import { Icon } from '../ui/icon'
import { cn, MotionSurface, Pressable, Text as InlineText, View } from '../ui/primitives'
import { pressFillStyle } from '../ui/press'
import { useUiColors } from '../ui/theme/use-ui-colors'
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

// The chat's icon sits centred under the bot's 40 pt avatar and its title starts where the bot's
// does (16 + 40 + 12 = 68); a worker's status under the chat's title, each child one step further in.
const LINE_INDENT = 68
const DEPTH_STEP = 24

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
  const colors = useUiColors()
  const t = useMobileTranslation()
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
    <View className="min-h-11 flex-row items-center">
      <Pressable
        className="min-w-0 flex-1"
        disabled={isReadOnly}
        onPress={press}
        accessibilityRole="button"
        accessibilityLabel={[label, summaryInFold ? null : text].filter(Boolean).join(', ')}
      >
        {({ pressed }) => (
          <MotionSurface
            className={cn('min-h-11 flex-row items-center gap-3 pl-4', !toggle && 'pr-4')}
            style={pressFillStyle(pressed, colors.fillPressed)}
          >
            <View className="w-10 items-center justify-center">
              <ChatBadgedIcon chat={chat} />
            </View>
            <Text
              weight={chat.unread ? 'semibold' : 'medium'}
              tone={dimmed ? 'muted' : 'foreground'}
              className="min-w-0 flex-1"
              numberOfLines={1}
            >
              {title}
            </Text>
            {text && !summaryInFold ? (
              <Text
                variant="footnote"
                tone="muted"
                className="max-w-[46%] shrink-0"
                numberOfLines={1}
              >
                {text}
              </Text>
            ) : null}
          </MotionSurface>
        )}
      </Pressable>
      {toggle ? (
        <Pressable
          className={cn('shrink-0', summaryInFold && 'max-w-[58%]')}
          disabled={isReadOnly}
          onPress={toggle}
          accessibilityRole="button"
          accessibilityLabel={summaryInFold && text ? `${foldLabel}, ${text}` : foldLabel}
          accessibilityState={{ expanded: open }}
          aria-expanded={open}
        >
          {({ pressed }) => (
            <MotionSurface
              className="min-h-11 min-w-11 flex-row items-center justify-end gap-1 pr-4 pl-2"
              style={pressFillStyle(pressed, colors.fillPressed)}
            >
              {summaryInFold ? (
                <Text variant="footnote" tone="muted" className="shrink" numberOfLines={1}>
                  {text}
                </Text>
              ) : null}
              <Icon
                icon={open ? ChevronDown : ChevronRight}
                size={16}
                color={colors.mutedForeground}
              />
            </MotionSurface>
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
  const t = useMobileTranslation()
  const { paging, steps, stepsKey } = facts
  return (
    <View
      className="min-h-11 flex-row items-center gap-1 pr-4"
      style={{ paddingLeft: LINE_INDENT + DEPTH_STEP }}
    >
      {paging ? (
        <MobileBotTextButton
          label={botSidebarWorkerPagingLabel(t, paging)}
          onPress={() => setBotChatSteps(stepsKey, steps + 1)}
        />
      ) : null}
      {paging && steps > 0 ? (
        <Text variant="caption" tone="muted">
          ·
        </Text>
      ) : null}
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
  const t = useMobileTranslation()
  if (!note) {
    return null
  }
  const text =
    note === 'handed-over'
      ? t('bots.chats.handedOverInline', 'handed over')
      : t('bots.chats.fromClosedChatInline', 'from closed chat')
  return <InlineText className="font-regular text-muted-foreground">{` · ${text}`}</InlineText>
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
  const colors = useUiColors()
  const now = useNow(30_000, true)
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
      className={item.isActive ? 'bg-fill' : undefined}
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
        <MotionSurface
          className="min-h-11 flex-row items-center gap-2 pr-4"
          style={[
            { paddingLeft: LINE_INDENT + (facts.depth - 1) * DEPTH_STEP },
            pressFillStyle(pressed, colors.fillPressed)
          ]}
        >
          <View className="size-4 items-center justify-center">
            <AgentSpinner status={status ?? 'inactive'} workingMode={item.workingMode} />
          </View>
          {agent ? (
            <BotLineAgentLogos
              agent={agent}
              ringColor={item.isActive ? colors.fill : colors.background}
            />
          ) : (
            // Keeps the name in line with its siblings' when nobody works there.
            <View style={{ width: BOT_WORKSPACE_LINE_LOGO.size }} />
          )}
          {agent && agent.others > 0 ? (
            <BotLineAgentMore others={agent.others} needsYou={agent.othersNeedYou} />
          ) : null}
          <Text
            weight={item.unread ? 'semibold' : 'medium'}
            tone={view.dimmed ? 'muted' : 'foreground'}
            className="min-w-0 flex-1"
            numberOfLines={1}
          >
            {item.displayName || item.repo}
            <LineNote note={facts.note} />
          </Text>
          {view.hostContextLabel ? (
            <View className="max-w-[40%] shrink-0">
              <HostContextPill
                hostId={view.hostContextHostId ?? item.hostId}
                label={view.hostContextLabel}
                healthLabel={view.hostContextHealthLabel}
              />
            </View>
          ) : null}
        </MotionSurface>
      )}
    </Pressable>
  )
}

export const MobileBotWorkerLine = memo(WorkerLineComponent, areStructurallyEqual)
