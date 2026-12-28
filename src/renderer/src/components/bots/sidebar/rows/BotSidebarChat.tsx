// One chat row in the Bots sidebar, with its workers' workspaces when unfolded.
import React, { useRef, useState } from 'react'
import { AttachedWorktreeCards } from '@/components/sidebar/AttachedWorktreeCards'
import { useTranslate } from '@/i18n/use-translate'
import { renameOrcaChat } from '@/lib/agent-session/chat-rename/orca-chat-rename'
import { openBotHomeTab } from '@/lib/bot-catalog'
import { cn } from '@/lib/class-names'
import type { Bot } from '#shared/bot-types'
import { botChatOffersRename, botChatRenameSessionId } from '#shared/bots/chats/bot-chat-rename'
import type { BotOthersWorkScope } from '#shared/bots/sharing/bot-others-work'
import type { BotSidebarChatView } from '#shared/bots/sidebar/bot-sidebar-tree'
import type { Worktree } from '#shared/worktree/types'
import {
  BotChatContextMenu,
  BotChatMoreButton,
  botChatHasMenu
} from '../../chat-tree/BotChatRowMenu'
import { useBotChatPress } from '../../chat-tree/BotChatRowControls'
import { BotChatTitleEditor } from '../../chat-tree/BotChatTitleEditor'
import { BotChatStatusSlot } from '../../chats/BotChatOriginIcon'
import { openBotSession } from '../../chats/bot-session-open'
import { useBotChatAsks } from '../../chats/use-bot-chat-asks'
import { BotNeedsYouBadge } from '../../needs-you/BotNeedsYouBadge'
import { BotWorkerPaging } from '../../work/BotWorkerPaging'
import type { BotWorkerLines } from '../../work/use-bot-worker-lines'
import { BOT_ROW_END_CLASS_NAME, BotRowText } from './BotRowText'

export function BotSidebarChat({
  bot,
  view,
  folded,
  active,
  onOlderFocus,
  workerLines,
  others,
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
  workerLines: BotWorkerLines
  others: BotOthersWorkScope | null
  lineageChildrenByParentIdentity: ReadonlyMap<string, Worktree[]>
  onStep: (steps: number) => void
  onOpen: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { chat, foldable, open, lines, paging, steps } = view
  const { toggle, highlight } = useBotChatPress(bot, chat.chatId)
  const [renaming, setRenaming] = useState(false)
  const rowRef = useRef<HTMLDivElement>(null)
  const title = chat.origin === 'home' ? t('bots.chats.home', 'Home Chat') : chat.title
  const { waiting, running, beside, label } = useBotChatAsks(bot, view, title, others)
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
      <BotChatContextMenu
        bot={bot}
        chat={chat}
        onOpen={() => pressRow({ detail: 1 })}
        onRename={botChatOffersRename(chat) ? () => setRenaming(true) : undefined}
      >
        {/* Its label names the slot's kind and state. */}
        <div
          ref={rowRef}
          role="button"
          data-bot-sidebar-chat={chat.chatId}
          aria-label={label}
          // The chat whose tab is in front reads as the current row, as the open workspace's does.
          aria-current={active ? 'true' : undefined}
          tabIndex={0}
          aria-expanded={foldable ? open : undefined}
          className={cn(
            'group/bot-chat flex h-6 min-w-0 cursor-pointer items-center gap-1.5 rounded-md pl-1 text-xs text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
            BOT_ROW_END_CLASS_NAME.line,
            active ? 'bg-worktree-sidebar-foreground/10' : 'worktree-sidebar-card-hover'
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
          {/* Outside BotRowText, whose end mask would hide the draft's tail and caret. */}
          {renaming ? (
            <BotChatTitleEditor
              title={title}
              onSave={(next) => renameOrcaChat(bot.hostId, botChatRenameSessionId(chat), next)}
              onClose={(how) => {
                setRenaming(false)
                if (how === 'keyboard') {
                  rowRef.current?.focus()
                }
              }}
            />
          ) : (
            <BotRowText
              value={waiting && !running ? null : beside}
              badge={waiting ? <BotNeedsYouBadge count={waiting} /> : null}
              fold={foldable ? { open, name: title, onToggle: () => toggle(open) } : null}
              menu={
                botChatHasMenu(chat) ? (
                  <BotChatMoreButton
                    bot={bot}
                    chat={chat}
                    onOpen={() => pressRow({ detail: 1 })}
                    onRename={botChatOffersRename(chat) ? () => setRenaming(true) : undefined}
                    // The line shows it, with the chevron.
                    className={cn('opacity-100', !foldable && '-mr-1.25')}
                  />
                ) : null
              }
            >
              <span
                className={cn(
                  'min-w-0 truncate text-foreground',
                  (chat.unread || active) && 'font-semibold'
                )}
              >
                {title}
              </span>
            </BotRowText>
          )}
        </div>
      </BotChatContextMenu>
      {open ? (
        <div className="-ml-1 flex flex-col gap-1">
          <AttachedWorktreeCards
            roots={lines}
            lineageChildrenByParentIdentity={lineageChildrenByParentIdentity}
            compactLine
            lineOwnerHostId={bot.hostId}
            {...workerLines}
            onOpen={onOpen}
          />
          {paging || steps > 0 ? (
            <BotWorkerPaging lines={lines} paging={paging} steps={steps} onStep={onStep} />
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
