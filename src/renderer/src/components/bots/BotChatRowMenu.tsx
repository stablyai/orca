// A bot chat row's menu, the same from its ⋯ and a right-click, in the Chats tab and the sidebar:
// Open, then Delete chat (stopping it when it runs), off with the reason while it can't go. The live
// Home, where the agent's mail and connectors land, has no Delete.
import type React from 'react'
import { ArrowUpRight, Ellipsis, FolderInput, FolderPlus, GitBranch, Trash2 } from 'lucide-react'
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
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  useDeleteOrcaChat,
  useOrcaChatDeleteHostReason
} from '@/lib/agent-session/chat-deletion/orca-chat-delete'
import type { Bot } from '../../../../shared/bot-types'
import { botChatOffersDelete, type BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  getWorktreeExecutionHostId,
  normalizeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useAppStore } from '@/store'
import { callBotRpc } from '@/lib/bot-hosts'
import { botErrorText } from './bot-presentation'

type MenuKind = 'dropdown' | 'context'

function placeWorktree(bot: Bot, worktreeId: string, chatId: string): void {
  void callBotRpc(bot, 'bots.chats.place', {
    bot: bot.name,
    worktreeId,
    chatId
  }).catch((error: unknown) => toast.error(botErrorText(error)))
}

function BotChatMenuItems({
  bot,
  chat,
  kind,
  onOpen,
  workspaces
}: {
  bot: Bot
  chat: BotChatTreeChat
  kind: MenuKind
  onOpen: () => void
  /** Supplied by the desktop sidebar; other chat surfaces keep their Open/Delete menu. */
  workspaces?: readonly Worktree[]
}): React.JSX.Element {
  const t = useTranslate()
  const deleteChat = useDeleteOrcaChat()
  const hostReason = useOrcaChatDeleteHostReason(bot.hostId)
  const lineage = useAppStoreKey('workspaceLineageByChildKey')
  const repos = useAppStoreKey('repos')
  const Item = kind === 'context' ? ContextMenuItem : DropdownMenuItem
  const Separator = kind === 'context' ? ContextMenuSeparator : DropdownMenuSeparator
  const Sub = kind === 'context' ? ContextMenuSub : DropdownMenuSub
  const SubTrigger = kind === 'context' ? ContextMenuSubTrigger : DropdownMenuSubTrigger
  const SubContent = kind === 'context' ? ContextMenuSubContent : DropdownMenuSubContent
  const label = t('bots.chats.delete', 'Delete chat')
  const botHomeKey = folderWorkspaceKey(bot.folderWorkspaceId)
  const owned = (workspaces ?? []).filter(
    (worktree) =>
      normalizeExecutionHostId(
        getWorktreeExecutionHostId(
          worktree,
          repos.find((repo) => repo.id === worktree.repoId)
        )
      ) === normalizeExecutionHostId(bot.hostId) &&
      worktree.botOwner?.placement !== 'top-level' &&
      worktree.instanceId !== undefined &&
      lineage[worktreeWorkspaceKey(worktree.id)]?.parentWorkspaceKey === botHomeKey
  )
  const bindable = owned.filter(
    (worktree) =>
      worktree.instanceId !== undefined &&
      bot.workspaceChatPlacements?.[worktree.instanceId] !== chat.chatId
  )
  const bound = owned.filter(
    (worktree) =>
      worktree.instanceId !== undefined &&
      bot.workspaceChatPlacements?.[worktree.instanceId] === chat.chatId
  )
  const createWorktree = (): void => {
    const state = useAppStore.getState()
    const setup = state.projectHostSetups.find(
      (candidate) =>
        candidate.setupState === 'ready' &&
        normalizeExecutionHostId(candidate.hostId) === normalizeExecutionHostId(bot.hostId)
    )
    appStoreActions.openModal('new-workspace-composer', {
      ...(setup
        ? {
            initialRepoId: setup.repoId,
            initialWorkspaceTarget: {
              projectId: setup.projectId,
              hostId: setup.hostId,
              projectHostSetupId: setup.id
            }
          }
        : {}),
      initialParentWorktreeId: bot.folderWorkspaceId,
      botChat: { hostId: bot.hostId, bot: bot.name, chatId: chat.chatId },
      telemetrySource: 'sidebar'
    })
  }
  const bindWorktree = (worktreeId: string): void => {
    placeWorktree(bot, worktreeId, chat.chatId)
  }
  return (
    <>
      <Item onSelect={onOpen}>
        <ArrowUpRight className="size-3.5" />
        {t('bots.chats.open', 'Open')}
      </Item>
      {workspaces ? (
        <>
          <Item onSelect={createWorktree}>
            <FolderPlus className="size-3.5" />
            {t('bots.chats.createWorktree', 'Create worktree')}
          </Item>
          <Sub>
            <SubTrigger disabled={bindable.length === 0}>
              <FolderInput className="size-3.5" />
              {t('bots.chats.bindWorktree', 'Bind existing worktree')}
            </SubTrigger>
            {bindable.length > 0 ? (
              <SubContent className="w-56">
                <div className="scrollbar-sleek max-h-80 overflow-y-auto">
                  {bindable.map((worktree) => (
                    <Item key={worktree.id} onSelect={() => bindWorktree(worktree.id)}>
                      <GitBranch className="size-3.5 shrink-0" />
                      <span className="truncate">{worktree.displayName}</span>
                    </Item>
                  ))}
                </div>
              </SubContent>
            ) : null}
          </Sub>
          {bound.map((worktree) => (
            <Item key={worktree.id} onSelect={() => placeWorktree(bot, worktree.id, 'auto')}>
              <GitBranch className="size-3.5" />
              {t('bots.chats.unbindWorktree', 'Unbind {{name}}', { name: worktree.displayName })}
            </Item>
          ))}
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
  onOpen,
  workspaces,
  children
}: {
  bot: Bot
  chat: BotChatTreeChat
  onOpen: () => void
  workspaces?: readonly Worktree[]
  children: React.ReactElement
}): React.JSX.Element {
  if (!botChatHasMenu(chat)) {
    return children
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-44">
        <BotChatMenuItems
          bot={bot}
          chat={chat}
          kind="context"
          onOpen={onOpen}
          workspaces={workspaces}
        />
      </ContextMenuContent>
    </ContextMenu>
  )
}

/** The row's ⋯, shown on hover, focus or while open; rows using it carry `group/bot-chat`. */
export function BotChatMoreButton({
  bot,
  chat,
  onOpen,
  workspaces,
  className
}: {
  bot: Bot
  chat: BotChatTreeChat
  onOpen: () => void
  workspaces?: readonly Worktree[]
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
        className="w-44"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <BotChatMenuItems
          bot={bot}
          chat={chat}
          kind="dropdown"
          onOpen={onOpen}
          workspaces={workspaces}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
