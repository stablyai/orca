import React, { useState } from 'react'
import { AttachedWorktreeCards } from '@/components/sidebar/AttachedWorktreeCards'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { openBotHomeTab } from '@/lib/bot-catalog'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../shared/bot-types'
import { chatFoldSummary } from '../../../../shared/bots/bot-chat-tree'
import {
  botSidebarWorkerPagingLabel,
  type BotSidebarChatTrailing,
  type BotSidebarChatView
} from '../../../../shared/bots/bot-sidebar-tree'
import type { Worktree } from '../../../../shared/worktree/types'
import { BotChatStatusSlot, useBotChatLabel } from './BotChatOriginIcon'
import { BotChatPaging, BotChatRowEnd, useBotChatPress } from './BotChatRowControls'
import { BotChatContextMenu, BotChatMoreButton, botChatHasMenu } from './BotChatRowMenu'
import { openBotSession } from './bot-session-open'
import {
  BotChatSwarmBadge,
  BotChatSwarmBoardPortal,
  BotChatSwarmMemberList
} from './BotChatSwarmSection'
import { useBotChatSwarmControls } from './use-bot-chat-swarm'

/** An older chat's row with nothing under it: no fold, no workspace lines, its time at the edge. */
export function olderRowView(chatView: BotSidebarChatView<Worktree>): BotSidebarChatView<Worktree> {
  const at = chatView.chat.lastActiveAt
  return {
    ...chatView,
    foldable: false,
    open: false,
    lines: [],
    paging: null,
    trailing: at > 0 ? { kind: 'time', at } : null
  }
}

function trailingText(
  t: Translate,
  trailing: BotSidebarChatTrailing | null,
  intlLocale: string
): string | null {
  return !trailing
    ? null
    : trailing.kind === 'summary'
      ? chatFoldSummary(t, trailing.counts)
      : formatUiShortTimeAgo(trailing.at, intlLocale)
}

export function BotSidebarChatRow({
  bot,
  view,
  folded,
  active,
  onOlderFocus,
  notes,
  lineageChildrenByParentIdentity,
  onStep,
  onOpen
}: {
  bot: Bot
  view: BotSidebarChatView<Worktree>
  /** Listed under "Hide older". */
  folded: boolean
  /** The chat's tab is the one in front of the bot's home. */
  active: boolean
  /** The row's chat id when focus enters a listed older row (or its menu), null when it leaves. */
  onOlderFocus: (chatId: string | null) => void
  notes: ReadonlyMap<string, string>
  lineageChildrenByParentIdentity: ReadonlyMap<string, Worktree[]>
  onStep: (steps: number) => void
  onOpen: () => void
}): React.JSX.Element {
  const intlLocale = useIntlLocale()
  const t = useTranslate()
  const { chat, foldable, open, lines, paging, steps } = view
  const { toggle, highlight } = useBotChatPress(bot, chat.chatId)
  const swarmControls = useBotChatSwarmControls(bot, chat, { enabled: !folded })
  const [swarmExpanded, setSwarmExpanded] = useState(false)
  const canFold = foldable || (!folded && swarmControls.swarm.hasActivity)
  const isOpen = foldable ? open : canFold && swarmExpanded
  const handleToggleFold = (): void => {
    if (foldable) {
      toggle(open)
    } else {
      setSwarmExpanded((prev) => !prev)
    }
  }
  const title = chat.origin === 'home' ? t('bots.chats.home', 'Home Chat') : chat.title
  const label = useBotChatLabel(chat, title)
  const trailing = trailingText(t, view.trailing, intlLocale)
  // A press only switches to the chat; only the chevron shows or hides its workers. Pressed while
  // its chat is already in front, it flashes that chat's pane so the press visibly lands.
  const pressRow = (event: { detail: number; repeat?: boolean }): void => {
    if (event.detail > 1 || event.repeat) {
      return
    }
    if (active) {
      highlight()
    }
    if (chat.origin === 'home') {
      void openBotHomeTab(bot)
    } else {
      openBotSession(bot, chat.chatId)
    }
  }

  return (
    <div
      className="flex flex-col gap-1"
      data-bot-sidebar-older-chat={folded ? '' : undefined}
      onFocus={folded ? () => onOlderFocus(chat.chatId) : undefined}
      onBlur={folded ? () => onOlderFocus(null) : undefined}
    >
      <BotChatContextMenu bot={bot} chat={chat} onOpen={() => pressRow({ detail: 1 })}>
        {/* Its label names the slot's kind and state; pr-0.5 puts the chevron on the bot chevron's edge. */}
        <div
          role="button"
          data-bot-sidebar-chat={chat.chatId}
          aria-label={[label, trailing].filter(Boolean).join(' · ')}
          // The chat whose tab is in front reads as the current row, as the open workspace's does.
          aria-current={active ? 'true' : undefined}
          tabIndex={0}
          aria-expanded={canFold ? isOpen : undefined}
          className={cn(
            'group/bot-chat flex h-6 min-w-0 cursor-pointer items-center gap-1.5 rounded-md pr-0.5 pl-1 text-xs text-muted-foreground outline-none hover:bg-sidebar-accent focus-visible:ring-[3px] focus-visible:ring-ring/50',
            active && 'bg-sidebar-accent'
          )}
          onClick={pressRow}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              pressRow(event)
            }
          }}
        >
          <BotChatStatusSlot chat={chat} />
          <span
            className={cn(
              'min-w-0 flex-1 truncate text-foreground',
              (chat.unread || active) && 'font-semibold'
            )}
          >
            {title}
          </span>
          <BotChatSwarmBadge
            swarm={swarmControls.swarm}
            compact
            onOpenBoard={swarmControls.openBoard}
          />
          <BotChatRowEnd
            text={trailing}
            fold={canFold ? { open: isOpen, name: title, onToggle: handleToggleFold } : null}
            menu={
              botChatHasMenu(chat) ? (
                <BotChatMoreButton bot={bot} chat={chat} onOpen={() => pressRow({ detail: 1 })} />
              ) : null
            }
            className="max-w-[60%]"
          />
        </div>
      </BotChatContextMenu>
      {isOpen ? (
        <div className="ml-3 flex flex-col gap-1">
          <BotChatSwarmMemberList
            swarm={swarmControls.swarm}
            onInspectMember={swarmControls.inspectMember}
            onOpenBoard={swarmControls.openBoard}
          />
          {lines.length > 0 ? (
            <AttachedWorktreeCards
              roots={lines}
              lineageChildrenByParentIdentity={lineageChildrenByParentIdentity}
              compactLine
              lineOwnerHostId={bot.hostId}
              lineNotes={notes}
              onOpen={onOpen}
            />
          ) : null}
          <BotChatPaging
            more={
              paging
                ? [
                    {
                      label: botSidebarWorkerPagingLabel(t, paging),
                      onClick: () => onStep(steps + 1)
                    }
                  ]
                : []
            }
            onFewer={steps > 0 ? () => onStep(0) : null}
            className="pr-2 pb-1 pl-1"
          />
        </div>
      ) : null}
      <BotChatSwarmBoardPortal
        swarm={swarmControls.swarm}
        open={swarmControls.boardOpen}
        initialTab={swarmControls.boardTab}
        initialMemberName={swarmControls.boardMemberName}
        onClose={swarmControls.closeBoard}
      />
    </div>
  )
}
