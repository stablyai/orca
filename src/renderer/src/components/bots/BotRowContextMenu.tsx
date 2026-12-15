import React from 'react'
import {
  Bell,
  BellMinus,
  BellOff,
  BellRing,
  Copy,
  Pause,
  Pencil,
  Play,
  Settings,
  Trash2,
  UserPlus,
  X,
  Users
} from 'lucide-react'
import { toast } from 'sonner'
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { updateBot } from '@/lib/bot-catalog'
import { useBotHostOffline } from '@/lib/bot-host-views'
import {
  getSidebarWorkspaceMarkerWindowKey,
  useWindowOwnershipIndex
} from '@/lib/workspace/ownership/window-ownership-index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { Bot } from '../../../../shared/bot-types'
import { canRemoveBotGroupMember, type BotGroup } from '../../../../shared/bots/bot-group'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { copyPathText } from '@/lib/clipboard/copy-path-text'
import { botErrorMessage } from './bot-presentation'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import { openBotSettings } from './bot-settings-open'
import { BotMoveToFolderSubMenu } from './BotMoveToFolderSubMenu'
import { BotRowWindowMenuItems } from './BotRowWindowMenuItems'
import { useBotGroupDelete } from './use-bot-group-delete'
import { useDeleteBot } from './use-delete-bot'
import { appStoreActions } from '@/store/actions'

export { BotRowWindowMenuItems }

function BotSidebarRowMenuItems({
  workspaceId,
  hostId,
  isUnread,
  actionsDisabled = false,
  onRename,
  menuHeader = null,
  menuItems,
  menuFooter
}: {
  workspaceId: string
  hostId: ExecutionHostId
  isUnread: boolean
  actionsDisabled?: boolean
  onRename: () => void
  menuHeader?: React.ReactNode
  menuItems: React.ReactNode
  menuFooter: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const setWorkspaceUnreadByUser = appStoreActions.setWorkspaceUnreadByUser
  const toggleUnread = (): void => setWorkspaceUnreadByUser(workspaceId, !isUnread, hostId)
  return (
    <>
      {menuHeader}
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
    </>
  )
}

export function BotSidebarRowMenuContent({
  menuClassName = 'w-52',
  ...props
}: React.ComponentProps<typeof BotSidebarRowMenuItems> & {
  menuClassName?: string
}): React.JSX.Element {
  return (
    <ContextMenuContent className={menuClassName}>
      <BotSidebarRowMenuItems {...props} />
    </ContextMenuContent>
  )
}

export function BotRowMenuItems({
  bot,
  home,
  offline,
  hideFolderMenu = false,
  onNewFolder,
  onShare,
  linkGroup,
  onRemoveLink
}: {
  bot: Bot
  home: FolderWorkspace
  offline: boolean
  hideFolderMenu?: boolean
  onNewFolder?: (entryKeys: readonly string[]) => void
  onShare?: () => void
  linkGroup?: BotGroup
  onRemoveLink?: (group: BotGroup, bot: Bot) => void
}): React.JSX.Element {
  const t = useTranslate()
  const entryKey = botSidebarEntryKey(bot)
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
      {hideFolderMenu ? null : (
        <BotMoveToFolderSubMenu
          entryKeys={[entryKey]}
          currentEntryKey={entryKey}
          onNewFolder={onNewFolder}
          disabled={offline}
        />
      )}
      {linkGroup && onRemoveLink ? (
        <BotGroupLinkRemoveMenuItem
          group={linkGroup}
          bot={bot}
          onRemoveLink={onRemoveLink}
          separator
        />
      ) : null}
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => void copyPathText(home.folderPath)}>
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

/** Mounted inside ContextMenuContent so closed rows hold zero menu subscriptions. */
export function BotRowContextMenuBody({
  bot,
  home,
  windowKey,
  onRename,
  onShare,
  hideFolderMenu = false,
  onNewFolder
}: {
  bot: Bot
  home: FolderWorkspace
  windowKey: string | null
  onRename: () => void
  onShare?: () => void
  hideFolderMenu?: boolean
  onNewFolder?: (entryKeys: readonly string[]) => void
}): React.JSX.Element {
  const offline = useBotHostOffline(bot.hostId)
  const shared = useSharedBotHostOf(bot.hostId) !== null
  return (
    <BotSidebarRowMenuItems
      workspaceId={folderWorkspaceKey(home.id)}
      hostId={bot.hostId}
      isUnread={home.isUnread && !offline}
      actionsDisabled={offline || shared}
      onRename={onRename}
      menuHeader={
        <BotRowWindowMenuItems bot={bot} home={home} windowKey={windowKey} offline={offline} />
      }
      menuItems={
        shared ? null : (
          <BotRowMenuItems
            bot={bot}
            home={home}
            offline={offline}
            onShare={onShare}
            hideFolderMenu={hideFolderMenu}
            onNewFolder={onNewFolder}
          />
        )
      }
      menuFooter={shared ? null : <BotRowMenuFooter bot={bot} offline={offline} />}
    />
  )
}

export function BotGroupContextMenuBody({
  group,
  home,
  windowKey,
  onRename,
  onManageMembers
}: {
  group: BotGroup
  home: FolderWorkspace
  windowKey: string | null
  onRename: () => void
  onManageMembers: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const deleteGroup = useBotGroupDelete()
  return (
    <BotSidebarRowMenuItems
      workspaceId={folderWorkspaceKey(home.id)}
      hostId={group.hostId}
      isUnread={home.isUnread}
      onRename={onRename}
      menuHeader={
        windowKey ? (
          <BotRowWindowMenuItems
            bot={group}
            home={home}
            windowKey={windowKey}
            offline={false}
            allowPopOut={false}
          />
        ) : null
      }
      menuItems={
        <ContextMenuItem onSelect={onManageMembers}>
          <Users className="size-3.5" />
          {t('bots.groups.manageMembersMenu', 'Manage members…')}
        </ContextMenuItem>
      }
      menuFooter={
        <>
          <ContextMenuSeparator />
          <ContextMenuItem variant="destructive" onSelect={() => void deleteGroup(group)}>
            <Trash2 className="size-3.5" />
            {t('bots.groups.deleteGroupMenu', 'Delete group chat…')}
          </ContextMenuItem>
        </>
      }
    />
  )
}

/** The bot row's full context menu, shared by the expanded list, folded strip, and search results. */
export function BotRowContextMenuContent({
  bot,
  home,
  onRename,
  hideFolderMenu = false
}: {
  bot: Bot
  home: FolderWorkspace
  onRename: () => void
  hideFolderMenu?: boolean
}): React.JSX.Element {
  const windowKey = getSidebarWorkspaceMarkerWindowKey(
    folderWorkspaceKey(home.id),
    bot.hostId,
    useWindowOwnershipIndex()
  )
  return (
    <ContextMenuContent className={windowKey ? 'w-56' : 'w-52'}>
      <BotRowContextMenuBody
        bot={bot}
        home={home}
        windowKey={windowKey}
        onRename={onRename}
        hideFolderMenu={hideFolderMenu}
      />
    </ContextMenuContent>
  )
}

/** Mounted only while the context menu is open, so closed rows never subscribe to the mute map. */
function BotNotificationMuteMenuItem({ workspaceId }: { workspaceId: string }): React.JSX.Element {
  const t = useTranslate()
  const notificationsMuted = useAppStoreKey(
    'notificationsMutedByWorktree',
    (notificationsMutedByWorktree) => notificationsMutedByWorktree?.[workspaceId] === true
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
