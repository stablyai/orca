import { botSidebarEntryKey } from '../../hosts/bot-sidebar-entry-keys'
import { FolderMenuContext, MoveToBotFolder } from '../../folders/BotFolderMenu'
import React from 'react'
import {
  Bell,
  BellMinus,
  BellOff,
  BellRing,
  Copy,
  Eye,
  EyeOff,
  Pause,
  Pencil,
  Play,
  Settings,
  Trash2,
  UserPlus,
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
import { useBotAccess } from '@/lib/bots/use-bot-member-limit'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { copyPathText } from '@/lib/clipboard/copy-path-text'
import { botErrorMessage } from '../../core/bot-presentation'
import { openBotSettings } from '@/lib/bots/settings/bot-settings-open'
import { useBotGroupDelete } from '../../groups/use-bot-group-delete'
import { BotMoveMenuItem } from '../../move/BotMoveMenuItem'
import { useDeleteBot } from '../../core/use-delete-bot'
import { appStoreActions } from '@/store/actions'
import { BotRowWindowMenuItems } from './BotRowWindowMenuItems'

function BotSidebarRowMenuItems({
  entryKey,
  workspaceId,
  hostId,
  isUnread,
  actionsDisabled = false,
  onRename,
  menuHeader = null,
  menuItems,
  menuFooter
}: {
  entryKey: string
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
  // Read marks on a shared bot's computer are its owner's.
  const shared = useSharedBotHostOf(hostId) !== null
  const hidden = React.useContext(FolderMenuContext)?.pins?.hidden.has(entryKey)
  const toggleUnread = (): void => setWorkspaceUnreadByUser(workspaceId, !isUnread, hostId)
  return (
    <>
      {menuHeader}
      {!hidden && (
        <>
          <ContextMenuItem disabled={actionsDisabled} onSelect={onRename}>
            <Pencil className="size-3.5" />
            {t('bots.row.rename', 'Rename')}
          </ContextMenuItem>
          <MoveToBotFolder keys={[entryKey]} />
        </>
      )}
      {menuItems}
      <ContextMenuItem disabled={actionsDisabled || shared} onSelect={toggleUnread}>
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
  onShare
}: {
  bot: Bot
  home: FolderWorkspace
  offline: boolean
  onShare?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  // Its folder is on its owner's computer.
  const owner = useBotAccess(bot) === 'owner'
  const pins = React.useContext(FolderMenuContext)?.pins
  const key = botSidebarEntryKey(bot)
  const hidden = pins?.hidden.has(key)
  const run = (work: Promise<unknown>): void => {
    work.catch((error: unknown) => toast.error(botErrorMessage(error)))
  }
  return (
    <>
      {owner && pins && (
        <ContextMenuItem onSelect={() => pins.setHidden(key, !hidden)}>
          {hidden ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
          {hidden
            ? t('bots.visibility.show', 'Show in sidebar')
            : t('bots.visibility.hide', 'Hide from sidebar')}
        </ContextMenuItem>
      )}
      <ContextMenuItem onSelect={() => openBotSettings(bot)}>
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
      <BotMoveMenuItem bot={bot} />
      {owner ? (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={() => void copyPathText(home.folderPath)}>
            <Copy className="size-3.5" />
            {t('bots.row.copyPath', 'Copy Path')}
          </ContextMenuItem>
        </>
      ) : null}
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

/** A teammate's agent is only its owner's to manage; one no longer shared can be removed from here. */
export function SharedBotRowMenuFooter({ bot }: { bot: Bot }): React.JSX.Element | null {
  const t = useTranslate()
  const host = useSharedBotHostOf(bot.hostId)
  return host?.ended ? (
    <>
      <ContextMenuSeparator />
      <ContextMenuItem
        onSelect={() =>
          void window.api.sharedBotHosts.removeEnded?.({ environmentId: host.environmentId })
        }
      >
        <Trash2 className="size-3.5" />
        {t('bots.sharedAgents.removeEnded', 'Remove {{bot}}', { bot: bot.name })}
      </ContextMenuItem>
    </>
  ) : null
}

/** Mounted inside ContextMenuContent so closed rows hold zero menu subscriptions. */
export function BotRowContextMenuBody({
  bot,
  home,
  windowKey,
  onRename,
  onShare
}: {
  bot: Bot
  home: FolderWorkspace
  windowKey: string | null
  onRename: () => void
  onShare?: () => void
}): React.JSX.Element {
  const offline = useBotHostOffline(bot.hostId)
  const access = useBotAccess(bot)
  return (
    <BotSidebarRowMenuItems
      entryKey={botSidebarEntryKey(bot)}
      workspaceId={folderWorkspaceKey(home.id)}
      hostId={bot.hostId}
      isUnread={home.isUnread && !offline}
      actionsDisabled={offline || access === 'use'}
      onRename={onRename}
      menuHeader={
        <BotRowWindowMenuItems bot={bot} home={home} windowKey={windowKey} offline={offline} />
      }
      menuItems={
        access === 'use' ? null : (
          <BotRowMenuItems
            bot={bot}
            home={home}
            offline={offline}
            onShare={access === 'owner' ? onShare : undefined}
          />
        )
      }
      menuFooter={
        access === 'owner' ? (
          <BotRowMenuFooter bot={bot} offline={offline} />
        ) : (
          <SharedBotRowMenuFooter bot={bot} />
        )
      }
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
  const offline = useBotHostOffline(group.hostId)
  return (
    <BotSidebarRowMenuItems
      entryKey={botSidebarEntryKey(group)}
      workspaceId={folderWorkspaceKey(home.id)}
      hostId={group.hostId}
      isUnread={home.isUnread}
      onRename={onRename}
      menuHeader={
        <BotRowWindowMenuItems bot={group} home={home} windowKey={windowKey} offline={offline} />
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
            {t('bots.groups.deleteGroupMenu', 'Delete group…')}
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
  onRename
}: {
  bot: Bot
  home: FolderWorkspace
  onRename: () => void
}): React.JSX.Element {
  const windowKey = getSidebarWorkspaceMarkerWindowKey(
    folderWorkspaceKey(home.id),
    bot.hostId,
    useWindowOwnershipIndex()
  )
  return (
    <ContextMenuContent className={windowKey ? 'w-56' : 'w-52'}>
      <BotRowContextMenuBody bot={bot} home={home} windowKey={windowKey} onRename={onRename} />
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
