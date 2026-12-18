import React from 'react'
import { Trash2, Users } from 'lucide-react'
import { toast } from 'sonner'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { openBotGroup } from '@/lib/bot-group-catalog'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../shared/bot-types'
import {
  botPreviewSignal,
  type BotPreviewSignal
} from '../../../../shared/bots/bot-collapsed-preview'
import { botGroupFaces } from '../../../../shared/bots/bot-group-face-layout'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { botGroupMemberBots } from '../../../../shared/bots/bot-sidebar-entries'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { BotAvatar } from './BotAvatar'
import { BotGroupFaces } from './BotGroupFaces'
import { openBotFromSidebar } from './BotRow'
import { BotRowContextMenuContent } from './BotRowContextMenu'
import { BotPreviewWorkingRing } from './bot-preview-indicators'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import type { useBotPreviewFacts } from './BotCollapsedPreview'
import { appStoreActions } from '@/store/actions'

type Fact = ReturnType<typeof useBotPreviewFacts>[number]

export type BotSidebarGridEntry =
  | { kind: 'bot'; id: string; bot: Bot; home: FolderWorkspace }
  | { kind: 'group'; id: string; group: BotGroup; home: FolderWorkspace }

const TILE_CLASS_NAME =
  'group/tile relative flex min-w-0 cursor-pointer flex-col items-center gap-1 rounded-md px-1 pt-2 pb-1.5 text-worktree-sidebar-foreground outline-none hover:bg-worktree-sidebar-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring'

function statusLabel(fact: Fact, signal: BotPreviewSignal, t: Translate): string {
  const status =
    signal === 'attention'
      ? t('sidebar.cardSlot.needsYou', 'Needs you')
      : fact.status === 'working' || fact.status === 'monitoring'
        ? t('sidebar.cardSlot.working', 'Working')
        : fact.paused
          ? t('bots.row.paused', 'Paused')
          : t('bots.row.idle', 'Idle')
  return [fact.bot.name, status, ...(fact.unread ? [t('bots.chats.unread', 'Unread')] : [])].join(
    ' · '
  )
}

function UnreadDot(): React.JSX.Element {
  return (
    <span
      aria-hidden
      className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-worktree-sidebar-foreground"
    />
  )
}

/** The Bots section as a grid of faces: more bots at a glance, each tile opening like its row. */
export function BotSidebarGrid({
  entries,
  facts,
  bots,
  activeWorkspaceId,
  activeGroupId,
  onOpenBot,
  onRenameInList,
  onManageMembers,
  onDeleteGroup
}: {
  entries: readonly BotSidebarGridEntry[]
  facts: readonly Fact[]
  bots: readonly Bot[]
  activeWorkspaceId: string | null
  activeGroupId: string | null | undefined
  onOpenBot: () => void
  /** Rename edits inline on the list row, so the grid switches back to the list first. */
  onRenameInList: (entryKey: string) => void
  onManageMembers: (group: BotGroup) => void
  onDeleteGroup: (group: BotGroup) => unknown
}): React.JSX.Element {
  const t = useTranslate()
  const factByKey = new Map(facts.map((fact) => [botSidebarEntryKey(fact.bot), fact]))
  return (
    <div
      role="list"
      data-bot-sidebar-grid=""
      className="grid grid-cols-[repeat(auto-fill,minmax(4.5rem,1fr))] gap-0.5 pt-0.5"
    >
      {entries.map((entry) => {
        const isUnread = entry.home.isUnread
        if (entry.kind === 'group') {
          const isActive = activeGroupId === entry.group.id
          return (
            <ContextMenu key={entry.id}>
              <ContextMenuTrigger asChild>
                <button
                  type="button"
                  role="listitem"
                  aria-label={entry.group.name}
                  aria-current={isActive || undefined}
                  title={entry.group.name}
                  className={cn(TILE_CLASS_NAME, isActive && 'bg-worktree-sidebar-accent')}
                  onClick={() => {
                    void openBotGroup(entry.group)
                      .then(onOpenBot)
                      .catch((error: unknown) => toast.error(String(error)))
                  }}
                >
                  <BotGroupFaces
                    faces={botGroupFaces(botGroupMemberBots(entry.group, bots), (bot) => bot.id)}
                    className="size-10"
                    slot={40}
                  />
                  <span className="w-full truncate text-center text-xs">{entry.group.name}</span>
                  {isUnread ? <UnreadDot /> : null}
                </button>
              </ContextMenuTrigger>
              <ContextMenuContent>
                <ContextMenuItem onSelect={() => onManageMembers(entry.group)}>
                  <Users className="size-3.5" />
                  {t('bots.groups.manageMembersMenu', 'Manage members…')}
                </ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem
                  variant="destructive"
                  onSelect={() => void onDeleteGroup(entry.group)}
                >
                  <Trash2 className="size-3.5" />
                  {t('bots.groups.deleteGroupMenu', 'Delete group…')}
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          )
        }
        const fact = factByKey.get(entry.id)
        const signal = fact ? botPreviewSignal(fact) : null
        const isActive = activeWorkspaceId === folderWorkspaceKey(entry.home.id)
        return (
          <ContextMenu key={entry.id}>
            <ContextMenuTrigger asChild>
              <button
                type="button"
                role="listitem"
                aria-label={fact ? statusLabel(fact, signal, t) : entry.bot.name}
                aria-current={isActive || undefined}
                title={entry.bot.name}
                className={cn(TILE_CLASS_NAME, isActive && 'bg-worktree-sidebar-accent')}
                onClick={() => openBotFromSidebar(entry.bot, onOpenBot)}
              >
                <span
                  className={cn(
                    'relative size-10 shrink-0 rounded-full',
                    signal === 'attention' &&
                      'ring-2 ring-status-warning-text ring-offset-2 ring-offset-worktree-sidebar',
                    entry.bot.paused && 'opacity-50'
                  )}
                >
                  <BotAvatar bot={entry.bot} className="size-10 rounded-full text-sm" />
                  {signal === 'working' ? <BotPreviewWorkingRing /> : null}
                </span>
                <span
                  className={cn(
                    'w-full truncate text-center text-xs',
                    isUnread ? 'font-semibold' : 'text-worktree-sidebar-foreground/85'
                  )}
                >
                  {entry.bot.name}
                </span>
                {isUnread ? <UnreadDot /> : null}
              </button>
            </ContextMenuTrigger>
            <BotRowContextMenuContent
              bot={entry.bot}
              home={entry.home}
              onRename={() => {
                appStoreActions.setBotSidebarView({ layout: 'list' })
                onRenameInList(entry.id)
              }}
            />
          </ContextMenu>
        )
      })}
    </div>
  )
}
