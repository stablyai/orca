import React from 'react'
import {
  useBotPairedServerAsk,
  useBots,
  useBotsEnabled,
  useListedBotItemsNeedingOwner
} from '@/lib/bot-catalog'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { BotNeedsYouBadge } from '@/components/bots/needs-you/BotNeedsYouBadge'
import {
  botAttentionCount,
  usePublishedBotNeedsYou
} from '@/components/bots/needs-you/bot-needs-you-published'
import type { Bot } from '#shared/bot-types'
import {
  findProjectBotForHeader,
  findProjectIdForRepo,
  isProjectOwnedBot
} from '#shared/bots/workspaces/project-bot'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'

function ProjectBotHeaderNeedsYouBadge({ bot }: { bot: Bot }): React.JSX.Element | null {
  const offline = useBotHostOffline(bot.hostId)
  const published = usePublishedBotNeedsYou(bot)
  const listedItems = useListedBotItemsNeedingOwner(bot)
  const pairedServerAsk = useBotPairedServerAsk(bot)
  if (offline) {
    return null
  }
  const count = botAttentionCount(published, listedItems, pairedServerAsk, 0)
  return count > 0 ? <BotNeedsYouBadge count={count} className="mr-0" /> : null
}

/** Shows the owning Project Bot's Needs-you count on the Project header (even while collapsed). */
export function RepoHeaderProjectBotBadge({
  repo,
  headerHostId
}: {
  repo: Repo
  headerHostId?: ExecutionHostId
}): React.JSX.Element | null {
  const botsEnabled = useBotsEnabled()
  const projects = useAppStoreKey('projects')
  const projectHostSetups = useAppStoreKey('projectHostSetups')
  const allBots = useBots(botsEnabled, 'roster')

  if (!botsEnabled) {
    return null
  }
  const projectId = findProjectIdForRepo(repo, projects, projectHostSetups)
  if (!projectId) {
    return null
  }
  const bot = findProjectBotForHeader({
    bots: allBots.filter(isProjectOwnedBot),
    projectId,
    repo,
    headerHostId
  })
  return bot ? <ProjectBotHeaderNeedsYouBadge bot={bot} /> : null
}
