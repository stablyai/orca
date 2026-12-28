import React, { useState } from 'react'
import { Bot as BotIcon } from 'lucide-react'
import { toast } from 'sonner'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { createBot, readHostBots, useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { useBotHostHas } from '@/lib/bot-host-status'
import { openCreatedBot } from '@/components/bots/create/bot-create-open'
import { botErrorText } from '@/components/bots/core/bot-presentation'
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

/** Project header menu action to open an existing Project Bot or enable one in a single click. */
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
      <DropdownMenuItem onSelect={() => openProjectBotFromMenu(existingBot)}>
        <BotIcon className="size-3.5" />
        {t('sidebar.projectBot.open', 'Open Project Bot')}
      </DropdownMenuItem>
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
