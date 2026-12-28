import React, { useState } from 'react'
import { Bot as BotIcon, MessageSquarePlus, Settings } from 'lucide-react'
import { toast } from 'sonner'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { createBot, readHostBots, useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { useBotHostHas } from '@/lib/bot-host-status'
import { openBotSettings } from '@/lib/bots/settings/bot-settings-open'
import { openCreatedBot } from '@/components/bots/create/bot-create-open'
import { botErrorMessage, botErrorText } from '@/components/bots/core/bot-presentation'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '#shared/bot-types'
import { BOTS_PROJECT_OWNED_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import {
  findProjectBot,
  findProjectIdForRepo,
  pickProjectBotName,
  resolveProjectBotHostId
} from '#shared/bots/workspaces/project-bot'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'

const NOOP = (): void => {}

function openProjectBotFromMenu(bot: Bot): void {
  const { activeWorktreeId: beforeId, activeWorkspaceExecutionHostId: beforeHostId } =
    useAppStore.getState()
  void import('@/components/bots/sidebar/rows/BotRow').then(({ openBotFromSidebar }) => {
    const current = useAppStore.getState()
    if (
      current.activeWorktreeId !== beforeId ||
      current.activeWorkspaceExecutionHostId !== beforeHostId
    ) {
      return
    }
    openBotFromSidebar(bot, NOOP)
  })
}

function startProjectBotNewChat(bot: Bot): void {
  void Promise.all([
    import('@/components/bots/chats/bot-session-open'),
    import('@/components/bots/work/workspace-agent-target')
  ]).then(([{ startAndOpenBotChat }, { resolveWorkspaceAction, startWorkspaceAgentSession }]) => {
    const resolved = resolveWorkspaceAction(bot)
    startAndOpenBotChat(
      resolved.agent,
      () => startWorkspaceAgentSession(resolved.agent, { agent: bot.agent }, resolved.workspaceId),
      (error) => void toast.error(botErrorMessage(error))
    )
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

/** Project header menu actions to enable, open, start a chat with, or configure a Project Bot. */
export function RepoHeaderProjectBotMenuItem({ repo }: { repo: Repo }): React.JSX.Element | null {
  const t = useTranslate()
  const botsEnabled = useBotsEnabled()
  const projects = useAppStoreKey('projects')
  const projectHostSetups = useAppStoreKey('projectHostSetups')
  const targetHostId = resolveProjectBotHostId(repo)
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

  const existingBot = findProjectBot(bots, project.id, targetHostId)
  if (existingBot) {
    return (
      <>
        <DropdownMenuItem onSelect={() => openProjectBotFromMenu(existingBot)}>
          <BotIcon className="size-3.5" />
          {t('sidebar.projectBot.open', 'Open Project Bot')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => startProjectBotNewChat(existingBot)}>
          <MessageSquarePlus className="size-3.5" />
          {t('sidebar.projectBot.newChat', 'New Project Bot Chat')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => openBotSettings(existingBot)}>
          <Settings className="size-3.5" />
          {t('sidebar.projectBot.settings', 'Project Bot Settings')}
        </DropdownMenuItem>
      </>
    )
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
