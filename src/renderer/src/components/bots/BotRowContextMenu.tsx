import React from 'react'
import {
  Bell,
  BellMinus,
  BellOff,
  BellRing,
  Check,
  Copy,
  FolderInput,
  FolderPlus,
  Pause,
  Pencil,
  Play,
  Settings,
  Trash2,
  UserPlus,
  X
} from 'lucide-react'
import { toast } from 'sonner'
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { updateBot } from '@/lib/bot-catalog'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../shared/bot-types'
import { canRemoveBotGroupMember, type BotGroup } from '../../../../shared/bots/bot-group'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import {
  getBotSidebarFolderPlacement,
  indexBotSidebarFolders,
  listBotSidebarFolders
} from '../../../../shared/bots/bot-sidebar-folders'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { botErrorMessage } from './bot-presentation'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import { openBotSettings } from './bot-settings-open'
import { moveBotSidebarEntriesToFolder } from './unfold-bot-sidebar-folders'
import { useDeleteBot } from './use-delete-bot'
import { appStoreActions } from '@/store/actions'

export function BotSidebarRowMenuContent({
  workspaceId,
  hostId,
  isUnread,
  actionsDisabled = false,
  onRename,
  menuItems,
  menuFooter
}: {
  workspaceId: string
  hostId: ExecutionHostId
  isUnread: boolean
  actionsDisabled?: boolean
  onRename: () => void
  menuItems: React.ReactNode
  menuFooter: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const setWorkspaceUnreadByUser = appStoreActions.setWorkspaceUnreadByUser
  const toggleUnread = (): void => setWorkspaceUnreadByUser(workspaceId, !isUnread, hostId)
  return (
    <ContextMenuContent className="w-52">
      <ContextMenuItem disabled={actionsDisabled} onSelect={onRename}>
        <Pencil className="size-3.5" />
        {t('bots.row.rename', 'Rename')}
      </ContextMenuItem>
      {menuItems}
      <ContextMenuItem disabled={actionsDisabled} onSelect={toggleUnread}>
        {isUnread ? <BellOff className="size-3.5" /> : <Bell className="size-3.5" />}
        {isUnread ? t('bots.row.markRead', 'Mark Read') : t('bots.row.markUnread', 'Mark Unread')}
      </ContextMenuItem>
      <BotNotificationMuteMenuItem workspaceId={workspaceId} />
      {menuFooter}
    </ContextMenuContent>
  )
}

export function BotRowMenuItems({
  bot,
  home,
  offline,
  selectedEntryKeys,
  onNewFolder,
  onShare,
  linkGroup,
  onRemoveLink
}: {
  bot: Bot
  home: FolderWorkspace
  offline: boolean
  selectedEntryKeys?: readonly string[]
  onNewFolder?: (entryKeys: readonly string[]) => void
  onShare?: () => void
  linkGroup?: BotGroup
  onRemoveLink?: (group: BotGroup, bot: Bot) => void
}): React.JSX.Element {
  const t = useTranslate()
  const entryKey = botSidebarEntryKey(bot)
  const moveKeys =
    selectedEntryKeys && selectedEntryKeys.length > 1 && selectedEntryKeys.includes(entryKey)
      ? selectedEntryKeys
      : [entryKey]
  const run = (work: Promise<unknown>): void => {
    work.catch((error: unknown) => toast.error(botErrorMessage(error)))
  }
  return (
    <>
      <ContextMenuItem onSelect={() => openBotSettings(bot.id)}>
        <Settings className="size-3.5" />
        {t('bots.row.settings', 'Bot settings…')}
      </ContextMenuItem>
      {onShare ? (
        <ContextMenuItem disabled={offline} onSelect={onShare}>
          <UserPlus className="size-3.5" />
          {t('bots.row.share', 'Share…')}
        </ContextMenuItem>
      ) : null}
      <ContextMenuItem
        disabled={offline}
        onSelect={() => run(updateBot(bot, { paused: !bot.paused }))}
      >
        {bot.paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
        {bot.paused ? t('bots.row.resume', 'Resume bot') : t('bots.row.pause', 'Pause bot')}
      </ContextMenuItem>
      <BotMoveToFolderSubMenu
        entryKeys={moveKeys}
        currentEntryKey={moveKeys.length === 1 ? entryKey : undefined}
        onNewFolder={onNewFolder}
        disabled={offline}
      />
      {linkGroup && onRemoveLink ? (
        <BotGroupLinkRemoveMenuItem
          group={linkGroup}
          bot={bot}
          onRemoveLink={onRemoveLink}
          separator
        />
      ) : null}
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => window.api.ui.writeClipboardText(home.folderPath)}>
        <Copy className="size-3.5" />
        {t('bots.row.copyPath', 'Copy Path')}
      </ContextMenuItem>
    </>
  )
}

/** Removes only a group chat's link; the bot and every other placement stay. */
export function BotGroupLinkRemoveMenuItem({
  group,
  bot,
  onRemoveLink,
  separator = false
}: {
  group: BotGroup
  bot: Bot
  onRemoveLink: (group: BotGroup, bot: Bot) => void
  separator?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const canRemove = canRemoveBotGroupMember(group, bot.hostId)
  const reason = t('bots.groups.keepHostBot', 'Keep at least one bot on the group’s computer.')
  return (
    <>
      {separator ? <ContextMenuSeparator /> : null}
      <ContextMenuItem
        variant="destructive"
        disabled={!canRemove}
        title={canRemove ? undefined : reason}
        onSelect={() => onRemoveLink(group, bot)}
      >
        <X className="size-3.5" />
        {t('bots.groups.removeLinkMenu', 'Remove from group chat…')}
      </ContextMenuItem>
      {canRemove ? null : (
        <div className="px-2 py-1.5 text-xs leading-snug whitespace-normal text-destructive">
          {reason}
        </div>
      )}
    </>
  )
}

/** Projects' "Move to group" shape: pick a destination directly, or name a new folder first. */
export function BotMoveToFolderSubMenu({
  entryKeys,
  currentEntryKey,
  onNewFolder,
  isGroup = false,
  disabled = false
}: {
  entryKeys: readonly string[]
  currentEntryKey?: string
  onNewFolder?: (entryKeys: readonly string[]) => void
  isGroup?: boolean
  disabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { folders, placements } = useAppStore((s) => s.botSidebarFolders)
  const foldersById = indexBotSidebarFolders(folders)
  const current =
    currentEntryKey === undefined
      ? undefined
      : getBotSidebarFolderPlacement(placements[currentEntryKey], foldersById)
  const destinations = listBotSidebarFolders(folders)
  const move = (folderId: string | null | undefined): void => {
    void moveBotSidebarEntriesToFolder(entryKeys, folderId).catch((error: unknown) =>
      toast.error(botErrorMessage(error))
    )
  }
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger disabled={disabled}>
        <FolderInput className="size-3.5" />
        {entryKeys.length > 1
          ? t('bots.folders.moveBotsToFolder', 'Move {{count}} bots to folder', {
              count: entryKeys.length
            })
          : t('bots.folders.moveToFolder', 'Move to folder')}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="w-52">
        <ContextMenuLabel>{t('bots.folders.moveToFolder', 'Move to folder')}</ContextMenuLabel>
        {isGroup ? (
          <ContextMenuItem onSelect={() => move(null)}>
            {current === null ? <Check className="size-3.5" /> : <span className="size-3.5" />}
            {t('bots.folders.root', 'Top level')}
          </ContextMenuItem>
        ) : (
          <>
            <ContextMenuItem onSelect={() => move(undefined)}>
              {current === undefined ? (
                <Check className="size-3.5" />
              ) : (
                <span className="size-3.5" />
              )}
              {t('bots.folders.defaultLocation', 'Default location')}
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => move(null)}>
              {current === null ? <Check className="size-3.5" /> : <span className="size-3.5" />}
              {t('bots.folders.root', 'Top level')}
            </ContextMenuItem>
          </>
        )}
        {destinations.map(({ folder, depth }) => (
          <ContextMenuItem key={folder.id} onSelect={() => move(folder.id)} textValue={folder.name}>
            {current === folder.id ? <Check className="size-3.5" /> : <span className="size-3.5" />}
            <span className="truncate" style={{ paddingInlineStart: `min(${depth * 10}px, 40%)` }}>
              {folder.name}
            </span>
          </ContextMenuItem>
        ))}
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => onNewFolder?.(entryKeys)} disabled={!onNewFolder}>
          <FolderPlus className="size-3.5" />
          {t('bots.folders.newFolder', 'New folder…')}
        </ContextMenuItem>
      </ContextMenuSubContent>
    </ContextMenuSub>
  )
}

export function BotRowMenuFooter({
  bot,
  offline
}: {
  bot: Bot
  offline: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const handleDelete = useDeleteBot(bot)
  return (
    <>
      <ContextMenuSeparator />
      <ContextMenuItem
        variant="destructive"
        disabled={offline}
        onSelect={() => void handleDelete()}
      >
        <Trash2 className="size-3.5" />
        {t('bots.row.delete', 'Delete bot')}
      </ContextMenuItem>
    </>
  )
}

/** The bot row's full context menu, shared by the expanded list and the folded avatar strip. */
export function BotRowContextMenuContent({
  bot,
  home,
  onRename
}: {
  bot: Bot
  home: FolderWorkspace
  onRename: () => void
}): React.JSX.Element {
  const offline = useBotHostOffline(bot.hostId)
  const workspaceId = folderWorkspaceKey(home.id)
  const isUnread = home.isUnread && !offline
  return (
    <BotSidebarRowMenuContent
      workspaceId={workspaceId}
      hostId={bot.hostId}
      isUnread={isUnread}
      actionsDisabled={offline}
      onRename={onRename}
      menuItems={<BotRowMenuItems bot={bot} home={home} offline={offline} />}
      menuFooter={<BotRowMenuFooter bot={bot} offline={offline} />}
    />
  )
}

/** Mounted only while the context menu is open, so closed rows never subscribe to the mute map. */
function BotNotificationMuteMenuItem({ workspaceId }: { workspaceId: string }): React.JSX.Element {
  const t = useTranslate()
  const notificationsMuted = useAppStore(
    (s) => s.notificationsMutedByWorktree?.[workspaceId] === true
  )
  const toggleWorktreeNotificationsMuted = appStoreActions.toggleWorktreeNotificationsMuted
  return (
    <ContextMenuItem onSelect={() => toggleWorktreeNotificationsMuted(workspaceId)}>
      {notificationsMuted ? <BellRing className="size-3.5" /> : <BellMinus className="size-3.5" />}
      {notificationsMuted
        ? t(
            'auto.components.sidebar.WorktreeContextMenu.unmuteNotifications',
            'Unmute Notifications'
          )
        : t('auto.components.sidebar.WorktreeContextMenu.muteNotifications', 'Mute Notifications')}
    </ContextMenuItem>
  )
}
