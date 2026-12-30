import React, { useState } from 'react'
import {
  Bell,
  BellMinus,
  BellOff,
  BellRing,
  Bot as BotIcon,
  Copy,
  MessageSquarePlus,
  Pause,
  Play,
  Settings,
  Trash2,
  Unlink,
  UserPlus
} from 'lucide-react'
import { toast } from 'sonner'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import {
  createBot,
  openBotHomeTab,
  readHostBots,
  updateBot,
  useBots,
  useBotsEnabled
} from '@/lib/bot-catalog'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useBotHostHas } from '@/lib/bot-host-status'
import { copyPathText } from '@/lib/clipboard/copy-path-text'
import { openBotSettings } from '@/lib/bots/settings/bot-settings-open'
import { openCreatedBot } from '@/components/bots/create/bot-create-open'
import { botErrorMessage, botErrorText } from '@/components/bots/core/bot-presentation'
import { useDeleteBot } from '@/components/bots/core/use-delete-bot'
import { botNewChatLaunch } from '@/components/bots/chats/use-bot-new-chat-launch'
import { useBotPanelSharing } from '@/components/bots/team-share/use-bot-panel-sharing'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { selectFolderWorkspaceOnHost } from '@/store/workspaces/catalog/folder-workspace-record-index'
import type { Bot } from '#shared/bot-types'
import { BOTS_PROJECT_OWNED_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import {
  findProjectBotForHeader,
  findProjectIdForRepo,
  pickProjectBotName,
  resolveHeaderProjectBotHostId
} from '#shared/bots/workspaces/project-bot'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'

function openProjectBotFromMenu(bot: Bot): void {
  void openBotHomeTab(bot).catch((error: unknown) => {
    toast.error(botErrorMessage(error))
  })
}

async function enableProjectBot(args: {
  targetHostId: ExecutionHostId
  projectId: string
  projectDisplayName: string
  repoId: string
  onFinished: () => void
}): Promise<void> {
  try {
    const name = pickProjectBotName(args.projectDisplayName, readHostBots(args.targetHostId))
    const created = await createBot(args.targetHostId, {
      name,
      projectId: args.projectId,
      projectOwned: true
    })
    // Expand the project header if collapsed so the new Project Bot row is immediately visible.
    const state = useAppStore.getState()
    const projectKey = `project:${args.projectId}`
    const repoKey = `repo:${args.repoId}`
    if (state.collapsedGroups.has(projectKey)) {
      state.toggleCollapsedGroup(projectKey)
    }
    if (state.collapsedGroups.has(repoKey)) {
      state.toggleCollapsedGroup(repoKey)
    }
    await openCreatedBot(created)
  } catch (error) {
    toast.error(botErrorText(error))
  } finally {
    args.onFinished()
  }
}

function ExistingProjectBotMenuItems({
  bot,
  onShareBot
}: {
  bot: Bot
  onShareBot?: (bot: Bot) => void
}): React.JSX.Element {
  const t = useTranslate()
  const offline = useBotHostOffline(bot.hostId)
  const shared = useSharedBotHostOf(bot.hostId) !== null
  const actionsDisabled = offline || shared
  const { sharingOffered } = useBotPanelSharing()
  const handleDelete = useDeleteBot(bot)
  const home = useAppStoreFields(['folderWorkspaces', 'repos', 'projectGroups'], (state) =>
    selectFolderWorkspaceOnHost(state, bot.folderWorkspaceId, bot.hostId)
  )
  const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
  const isUnread = Boolean(home?.isUnread && !offline)
  const notificationsMuted = useAppStoreKey(
    'notificationsMutedByWorktree',
    (notificationsMutedByWorktree) => notificationsMutedByWorktree?.[workspaceId] === true
  )
  const runBotUpdate = (work: Promise<unknown>): void => {
    work.catch((error: unknown) => toast.error(botErrorMessage(error)))
  }

  return (
    <>
      <DropdownMenuItem
        disabled={offline || bot.paused}
        onSelect={() => botNewChatLaunch(bot).startSideChat(bot.agent)}
      >
        <MessageSquarePlus className="size-3.5" />
        {t('sidebar.projectBot.newChat', 'New Bot Chat')}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => openBotSettings(bot)}>
        <Settings className="size-3.5" />
        {t('sidebar.projectBot.settings', 'Project Bot Settings')}
      </DropdownMenuItem>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <BotIcon className="size-3.5" />
          {t('sidebar.projectBot.menu', 'Project Bot')}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          <DropdownMenuItem onSelect={() => openProjectBotFromMenu(bot)}>
            <BotIcon className="size-3.5" />
            {t('sidebar.projectBot.open', 'Open Project Bot')}
          </DropdownMenuItem>
          {!shared ? (
            <DropdownMenuItem
              disabled={offline}
              onSelect={() => runBotUpdate(updateBot(bot, { paused: !bot.paused }))}
            >
              {bot.paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
              {bot.paused ? t('bots.row.resume', 'Resume bot') : t('bots.row.pause', 'Pause bot')}
            </DropdownMenuItem>
          ) : null}
          {!shared && sharingOffered && onShareBot ? (
            <DropdownMenuItem disabled={offline} onSelect={() => onShareBot(bot)}>
              <UserPlus className="size-3.5" />
              {t('bots.row.share', 'Share…')}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem
            disabled={actionsDisabled}
            onSelect={() =>
              appStoreActions.setWorkspaceUnreadByUser(workspaceId, !isUnread, bot.hostId)
            }
          >
            {isUnread ? <BellOff className="size-3.5" /> : <Bell className="size-3.5" />}
            {isUnread
              ? t('bots.row.markRead', 'Mark Read')
              : t('bots.row.markUnread', 'Mark Unread')}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => appStoreActions.toggleWorktreeNotificationsMuted(workspaceId)}
          >
            {notificationsMuted ? (
              <BellRing className="size-3.5" />
            ) : (
              <BellMinus className="size-3.5" />
            )}
            {notificationsMuted
              ? t(
                  'auto.components.sidebar.WorktreeContextMenu.unmuteNotifications',
                  'Unmute Notifications'
                )
              : t(
                  'auto.components.sidebar.WorktreeContextMenu.muteNotifications',
                  'Mute Notifications'
                )}
          </DropdownMenuItem>
          {home?.folderPath ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => void copyPathText(home.folderPath)}>
                <Copy className="size-3.5" />
                {t('bots.row.copyPath', 'Copy Path')}
              </DropdownMenuItem>
            </>
          ) : null}
          {!shared ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={offline}
                onSelect={() => runBotUpdate(updateBot(bot, { projectOwned: false }))}
              >
                <Unlink className="size-3.5" />
                {t('sidebar.projectBot.convertToStandalone', 'Convert to standalone bot')}
              </DropdownMenuItem>
              <DropdownMenuItem
                variant="destructive"
                disabled={offline}
                onSelect={() => void handleDelete()}
              >
                <Trash2 className="size-3.5" />
                {t('bots.row.delete', 'Delete bot')}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    </>
  )
}

/** Project header menu actions to enable, open, or configure a Project Bot. */
export function RepoHeaderProjectBotMenuItem({
  repo,
  headerHostId,
  onShareBot
}: {
  repo: Repo
  headerHostId?: ExecutionHostId
  onShareBot?: (bot: Bot) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const botsEnabled = useBotsEnabled()
  const projects = useAppStoreKey('projects')
  const projectHostSetups = useAppStoreKey('projectHostSetups')
  const targetHostId = resolveHeaderProjectBotHostId(repo, headerHostId)
  const supported = useBotHostHas(targetHostId, BOTS_PROJECT_OWNED_RUNTIME_CAPABILITY)
  const bots = useBots(botsEnabled && supported, 'roster')
  const [creating, setCreating] = useState(false)

  if (!botsEnabled || !supported) {
    return null
  }

  const projectId = findProjectIdForRepo(repo, projects, projectHostSetups)
  const project = projectId ? (projects.find((entry) => entry.id === projectId) ?? null) : null
  if (!project) {
    return null
  }

  const existingBot = findProjectBotForHeader({
    bots,
    projectId: project.id,
    repo,
    headerHostId
  })
  if (existingBot) {
    return <ExistingProjectBotMenuItems bot={existingBot} onShareBot={onShareBot} />
  }

  const handleEnableProjectBot = (): void => {
    if (creating) {
      return
    }
    setCreating(true)
    void enableProjectBot({
      targetHostId,
      projectId: project.id,
      projectDisplayName: project.displayName,
      repoId: repo.id,
      onFinished: () => setCreating(false)
    })
  }

  return (
    <DropdownMenuItem disabled={creating} onSelect={handleEnableProjectBot}>
      <BotIcon className="size-3.5" />
      {t('sidebar.projectBot.enable', 'Enable Project Bot')}
    </DropdownMenuItem>
  )
}
