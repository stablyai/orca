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
  Play,
  Settings,
  SquareArrowOutUpRight,
  Trash2,
  UserPlus,
  X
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
import { useAppStore } from '@/store'
import type { Bot } from '../../../../shared/bot-types'
import { canRemoveBotGroupMember, type BotGroup } from '../../../../shared/bots/bot-group'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { BotWindowClaim } from '../../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { formatBotClaimRefusal } from '@/runtime/window-ownership/window-ownership-toast-labels'
import { botErrorMessage } from './bot-presentation'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import { openBotSettings } from './bot-settings-open'
import { BotMoveToFolderSubMenu } from './BotMoveToFolderSubMenu'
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

export function BotSidebarRowMenuContent({
  workspaceId,
  hostId,
  isUnread,
  actionsDisabled = false,
  onRename,
  menuHeader = null,
  menuItems,
  menuFooter,
  menuClassName = 'w-52'
}: {
  workspaceId: string
  hostId: ExecutionHostId
  isUnread: boolean
  actionsDisabled?: boolean
  onRename: () => void
  menuHeader?: React.ReactNode
  menuItems: React.ReactNode
  menuFooter: React.ReactNode
  menuClassName?: string
}): React.JSX.Element {
  const t = useTranslate()
  const setWorkspaceUnreadByUser = appStoreActions.setWorkspaceUnreadByUser
  const toggleUnread = (): void => setWorkspaceUnreadByUser(workspaceId, !isUnread, hostId)
  return (
    <ContextMenuContent className={menuClassName}>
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
  onRename,
  hideFolderMenu
}: {
  bot: Bot
  home: FolderWorkspace
  onRename: () => void
  hideFolderMenu: boolean
}): React.JSX.Element {
  const offline = useBotHostOffline(bot.hostId)
  const workspaceId = folderWorkspaceKey(home.id)
  const isUnread = home.isUnread && !offline
  const ownershipIndex = useWindowOwnershipIndex()
  const windowKey = getSidebarWorkspaceMarkerWindowKey(workspaceId, bot.hostId, ownershipIndex)
  return (
    <BotSidebarRowMenuContent
      workspaceId={workspaceId}
      hostId={bot.hostId}
      isUnread={isUnread}
      actionsDisabled={offline}
      onRename={onRename}
      menuHeader={
        <BotRowWindowMenuItems bot={bot} home={home} windowKey={windowKey} offline={offline} />
      }
      menuClassName={windowKey ? 'w-56' : 'w-52'}
      menuItems={
        <BotRowMenuItems bot={bot} home={home} offline={offline} hideFolderMenu={hideFolderMenu} />
      }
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
