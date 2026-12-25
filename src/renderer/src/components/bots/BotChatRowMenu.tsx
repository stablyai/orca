// A bot chat row's menu, the same from its ⋯ and a right-click, in the Chats tab and the sidebar:
// Open, then Delete chat (stopping it when it runs), off with the reason while it can't go. The live
// Home, where the agent's mail and connectors land, has no Delete.
import type React from 'react'
import { ArrowUpLeft, ArrowUpRight, Ellipsis, FolderTree, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { MenuItemBlockedReason } from '@/components/ui/menu-item-blocked-reason'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { startBotSession } from '@/lib/bot-catalog'
import { callBotRpc } from '@/lib/bot-hosts'
import { cn } from '@/lib/class-names'
import {
  useDeleteOrcaChat,
  useOrcaChatDeleteHostReason
} from '@/lib/agent-session/chat-deletion/orca-chat-delete'
import { appStoreActions } from '@/store/actions'
import type { Bot } from '../../../../shared/bot-types'
import { botChatOffersDelete, type BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import {
  botChatCanHaveParent,
  botChatCanHaveSubchat,
  botChatParentCandidates
} from '#shared/bots/chats/bot-chat-hierarchy'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { botErrorMessage } from './bot-presentation'
import { startAndOpenBotChat } from './bot-session-open'

type MenuKind = 'dropdown' | 'context'

/** Starts a new sub-chat nested under `parentChatId`, expands the parent row, and opens/focuses it. */
export function startBotSubchat(bot: Bot, parentChatId: string): void {
  appStoreActions.setBotChatFold(bot.hostId, bot.id, parentChatId, 'open')
  startAndOpenBotChat(
    bot,
    () => startBotSession(bot, { agent: bot.agent, parentChatId }),
    (error) => toast.error(botErrorMessage(error))
  )
}

function BotChatMenuItems({
  bot,
  chat,
  allChats,
  kind,
  onOpen
}: {
  bot: Bot
  chat: BotChatTreeChat
  allChats?: readonly BotChatTreeChat[]
  kind: MenuKind
  onOpen: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const deleteChat = useDeleteOrcaChat()
  const hostReason = useOrcaChatDeleteHostReason(bot.hostId)
  const Item = kind === 'context' ? ContextMenuItem : DropdownMenuItem
  const Separator = kind === 'context' ? ContextMenuSeparator : DropdownMenuSeparator
  const Sub = kind === 'context' ? ContextMenuSub : DropdownMenuSub
  const SubTrigger = kind === 'context' ? ContextMenuSubTrigger : DropdownMenuSubTrigger
  const SubContent = kind === 'context' ? ContextMenuSubContent : DropdownMenuSubContent
  const label = t('bots.chats.delete', 'Delete chat')
  const sharedBot = isSharedBotHost(bot.hostId)
  const canCreateSubchat = !sharedBot && botChatCanHaveSubchat(chat)
  const canNest = !sharedBot && allChats !== undefined && botChatCanHaveParent(chat)
  const candidates = canNest ? botChatParentCandidates(chat, allChats) : []
  const showHierarchySection =
    !sharedBot && (canCreateSubchat || Boolean(chat.parentChatId) || candidates.length > 0)
  const setParent = (parentChatId: string | null): void => {
    void callBotRpc(bot, 'bots.chats.setParent', {
      botId: bot.id,
      chatId: chat.chatId,
      parentChatId
    }).catch((error: unknown) => console.error('Failed to update bot chat parent:', error))
  }
  return (
    <>
      <Item onSelect={onOpen}>
        <ArrowUpRight className="size-3.5" />
        {t('bots.chats.open', 'Open')}
      </Item>
      {showHierarchySection ? (
        <>
          <Separator />
          {canCreateSubchat ? (
            <Item onSelect={() => startBotSubchat(bot, chat.chatId)}>
              <Plus className="size-3.5" />
              {t('bots.chats.newSubchat', 'New sub-chat')}
            </Item>
          ) : null}
          {candidates.length > 0 ? (
            <Sub>
              <SubTrigger>
                <FolderTree className="size-3.5" />
                {t('bots.chats.moveUnderChat', 'Move under chat')}
              </SubTrigger>
              <SubContent className="scrollbar-sleek max-h-64 w-52 overflow-y-auto">
                {candidates.map((candidate) => (
                  <Item
                    key={candidate.chatId}
                    onSelect={() => setParent(candidate.chatId)}
                    className="truncate"
                  >
                    <span className="truncate">
                      {candidate.origin === 'home'
                        ? t('bots.chats.home', 'Home Chat')
                        : candidate.title || t('bots.chats.untitled', 'New chat')}
                    </span>
                  </Item>
                ))}
              </SubContent>
            </Sub>
          ) : null}
          {chat.parentChatId ? (
            <Item onSelect={() => setParent(null)}>
              <ArrowUpLeft className="size-3.5" />
              {t('bots.chats.moveToTopLevel', 'Move to top level')}
            </Item>
          ) : null}
        </>
      ) : null}
      {botChatOffersDelete(chat) ? (
        <>
          <Separator />
          <DeleteItem
            label={label}
            reason={hostReason}
            kind={kind}
            onDelete={() => void deleteChat({ hostId: bot.hostId, sessionId: chat.chatId })}
          />
        </>
      ) : null}
    </>
  )
}

function DeleteItem({
  label,
  reason,
  kind,
  onDelete
}: {
  label: string
  reason: string | null
  kind: MenuKind
  onDelete: () => void
}): React.JSX.Element {
  const Item = kind === 'context' ? ContextMenuItem : DropdownMenuItem
  return (
    <MenuItemBlockedReason
      reason={reason}
      label={label}
      side={kind === 'context' ? 'right' : 'left'}
      render={(blocked) => (
        <Item variant="destructive" {...blocked} onSelect={reason ? undefined : onDelete}>
          <Trash2 className="size-3.5" />
          {label}
        </Item>
      )}
    />
  )
}

/** Whether the row offers the menu: a terminal-only run has no chat to delete. */
export function botChatHasMenu(chat: BotChatTreeChat): boolean {
  return !chat.run
}

/** Right-click on the row opens the menu. */
export function BotChatContextMenu({
  bot,
  chat,
  allChats,
  onOpen,
  children
}: {
  bot: Bot
  chat: BotChatTreeChat
  allChats?: readonly BotChatTreeChat[]
  onOpen: () => void
  children: React.ReactElement
}): React.JSX.Element {
  if (!botChatHasMenu(chat)) {
    return children
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-48">
        <BotChatMenuItems
          bot={bot}
          chat={chat}
          allChats={allChats}
          kind="context"
          onOpen={onOpen}
        />
      </ContextMenuContent>
    </ContextMenu>
  )
}

/** Lightweight hover `+` button beside `⋯` to start a new sub-chat directly under `chat`. */
export function BotChatNewSubchatButton({
  bot,
  chat,
  className
}: {
  bot: Bot
  chat: BotChatTreeChat
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  if (isSharedBotHost(bot.hostId) || !botChatCanHaveSubchat(chat)) {
    return null
  }
  const label = t('bots.chats.newSubchat', 'New sub-chat')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost-on-accent"
          size="icon-xs"
          draggable={false}
          data-bot-chat-new-subchat={chat.chatId}
          aria-label={label}
          className={cn('relative', className)}
          onClick={(event) => {
            event.stopPropagation()
            startBotSubchat(bot, chat.chatId)
          }}
          onDragStart={(event) => {
            event.preventDefault()
            event.stopPropagation()
          }}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <Plus className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  )
}

/** The row's ⋯, shown on hover, focus or while open; rows using it carry `group/bot-chat`. */
export function BotChatMoreButton({
  bot,
  chat,
  allChats,
  onOpen,
  className
}: {
  bot: Bot
  chat: BotChatTreeChat
  allChats?: readonly BotChatTreeChat[]
  onOpen: () => void
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!botChatHasMenu(chat)) {
    return null
  }
  return (
    <DropdownMenu modal={false}>
      {/* Shown on hover, focus or while open. */}
      <span
        data-chat-menu=""
        className={cn(
          'opacity-0 group-hover/bot-chat:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100',
          className
        )}
      >
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost-on-accent"
            size="icon-xs"
            aria-label={t('bots.chats.actions', 'Chat actions')}
            // Positioned, so it sits over a row's own full-size button.
            className="relative"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
          >
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
      </span>
      {/* React bubbles portal events to the row, which would open the chat on a menu pick. */}
      <DropdownMenuContent
        align="end"
        className="w-48"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <BotChatMenuItems
          bot={bot}
          chat={chat}
          allChats={allChats}
          kind="dropdown"
          onOpen={onOpen}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
