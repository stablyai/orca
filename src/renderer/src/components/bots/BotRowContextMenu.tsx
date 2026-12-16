import React from 'react'
import {
  AppWindow,
  Bell,
  BellMinus,
  BellOff,
  BellRing,
  Copy,
  LogIn,
  Pause,
  Pencil,
  Pin,
  PinOff,
  Play,
  Settings,
  SquareArrowOutUpRight,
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
  claimWindowItem,
  focusWindowByKey,
  isMainWindow,
  releaseWindowItem
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  getSidebarWorkspaceMarkerWindowKey,
  useWindowOwnershipIndex
} from '@/lib/workspace/ownership/window-ownership-index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { BotWindowClaim } from '../../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { formatBotClaimRefusal } from '@/runtime/window-ownership/window-ownership-toast-labels'
import { copyPathText } from '@/lib/clipboard/copy-path-text'
import { botErrorMessage } from './bot-presentation'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import { openBotSettings } from './bot-settings-open'
import { useBotGroupDelete } from './use-bot-group-delete'
import { useDeleteBot } from './use-delete-bot'
import { appStoreActions } from '@/store/actions'

export function BotRowWindowMenuItems({
  bot,
  home,
  windowKey,
  offline,
  allowPopOut = true
}: {
  bot: Pick<Bot, 'id' | 'hostId'>
  home: FolderWorkspace
  windowKey: string | null
  offline: boolean
  allowPopOut?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const supportsWindows =
    typeof window !== 'undefined' &&
    Boolean(window.api?.ownership) &&
    typeof window.api?.runtime?.call === 'function'
  if (!supportsWindows) {
    return null
  }
  const homeWorkspaceKey = folderWorkspaceKey(home.id)

  if (windowKey) {
    const handleShowWindow = (): void => {
      void focusWindowByKey(windowKey).catch((error: unknown) => {
        console.warn('[ownership] Focus bot window failed:', error)
      })
    }
    const handleMoveBack = (): void => {
      void releaseWindowItem(windowKey).catch((error: unknown) => {
        toast.error(
          error instanceof Error
            ? error.message
            : t('bots.windowMenu.moveBackFailed', 'Could not move bot back to main window.')
        )
      })
    }
    return (
      <>
        <ContextMenuItem onSelect={handleShowWindow}>
          <AppWindow className="size-3.5" />
          {t('sidebar.windowMenu.showWindow', 'Show Window')}
        </ContextMenuItem>
        <ContextMenuItem onSelect={handleMoveBack}>
          <LogIn className="size-3.5 rotate-180" />
          {t('bots.windowMenu.moveBackToMainWindow', 'Move back to main window')}
        </ContextMenuItem>
        <ContextMenuSeparator />
      </>
    )
  }

  if (!allowPopOut || !isMainWindow()) {
    return null
  }

  const handleOpenInNewWindow = (): void => {
    const claim: BotWindowClaim = {
      kind: 'bot',
      hostId: bot.hostId,
      homeWorkspaceKey,
      botId: bot.id
    }
    void claimWindowItem(claim, 'new-window')
      .then((result) => {
        // commit_failed already raised ownership:moveFailed and its error toast.
        if (!result.ok && result.code !== 'commit_failed') {
          toast.error(formatBotClaimRefusal(result.code, t))
        }
      })
      .catch((error: unknown) => {
        toast.error(
          error instanceof Error
            ? error.message
            : t('bots.windowMenu.failed', 'Could not open bot in a new window.')
        )
      })
  }

  return (
    <>
      <ContextMenuItem disabled={offline} onSelect={handleOpenInNewWindow}>
        <SquareArrowOutUpRight className="size-3.5" />
        {t('sidebar.windowMenu.openInNewWindow', 'Open in New Window')}
      </ContextMenuItem>
      <ContextMenuSeparator />
    </>
  )
}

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
  onShare
}: {
  bot: Bot
  home: FolderWorkspace
  offline: boolean
  onShare?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const run = (work: Promise<unknown>): void => {
    work.catch((error: unknown) => toast.error(botErrorMessage(error)))
  }
  return (
    <>
      <BotPinMenuItem bot={bot} />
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
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => void copyPathText(home.folderPath)}>
        <Copy className="size-3.5" />
        {t('bots.row.copyPath', 'Copy Path')}
      </ContextMenuItem>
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
  onShare
}: {
  bot: Bot
  home: FolderWorkspace
  windowKey: string | null
  onRename: () => void
  onShare?: () => void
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
          <BotRowMenuItems bot={bot} home={home} offline={offline} onShare={onShare} />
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
      hostId={LOCAL_EXECUTION_HOST_ID}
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

/** A pin is this device's view of the list, like its sort, so an offline or shared bot pins too. */
export function BotPinMenuItem({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const key = botSidebarEntryKey(bot)
  const pinned = useAppStore((s) => s.botSidebarView.pinnedIds.includes(key))
  const togglePin = (): void => {
    const { botSidebarView, setBotSidebarView } = useAppStore.getState()
    const others = botSidebarView.pinnedIds.filter((id) => id !== key)
    setBotSidebarView({ pinnedIds: pinned ? others : [...others, key] })
  }
  return (
    <ContextMenuItem onSelect={togglePin}>
      {pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
      {pinned ? t('bots.row.unpin', 'Unpin') : t('bots.row.pin', 'Pin to Top')}
    </ContextMenuItem>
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
