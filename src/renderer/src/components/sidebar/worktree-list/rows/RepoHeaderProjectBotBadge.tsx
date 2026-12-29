import React from 'react'
import { Activity, CircleX, Pause, Unplug } from 'lucide-react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import {
  openBotHomeTab,
  useBotPairedServerAsk,
  useListedBotItemsNeedingOwner
} from '@/lib/bot-catalog'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useBotHomeStatus } from '@/components/bots/home-chat/use-bot-home-status'
import { BotNeedsYouBadge } from '@/components/bots/needs-you/BotNeedsYouBadge'
import {
  botAttentionCount,
  usePublishedBotNeedsYou
} from '@/components/bots/needs-you/bot-needs-you-published'
import StatusIndicator from '../../workspace-card/surface/StatusIndicator'
import { CardWorkingSpinner } from '../../workspace-card/slots/WorktreeCardSlot'
import type { Bot } from '#shared/bot-types'
import { errorMessage } from '#shared/errors/error-message'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { GroupHeaderRow } from '#shared/sidebar-list/row-types'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getHeaderProjectBot, type ProjectBotHeaderBinding } from '../listing/render-row'
import type { SectionHeaderRowContext } from './section-header-row-context'

export type ProjectBotHeaderPresentation = {
  projectBot: ProjectBotHeaderBinding | undefined
  isActive: boolean
  surfaceAttributes: Record<string, string | undefined>
  surfaceClassName: string
  paddingInsetOffset: number
}

/** Builds active/hover styling and ARIA attributes when a Project header acts as a Project Bot entry. */
export function resolveProjectBotHeaderPresentation(
  row: GroupHeaderRow,
  isRepoHeader: boolean,
  ctx: SectionHeaderRowContext
): ProjectBotHeaderPresentation {
  const projectBot = isRepoHeader ? getHeaderProjectBot(row) : undefined
  if (!projectBot) {
    return {
      projectBot: undefined,
      isActive: false,
      surfaceAttributes: {},
      surfaceClassName: 'w-full',
      paddingInsetOffset: 0
    }
  }
  const isActive = Boolean(
    !projectBot.subChatActive &&
    ctx.activeWorktreeId &&
    physicalWorkspaceOf(ctx.activeWorktreeId) === folderWorkspaceKey(projectBot.home.id) &&
    (!ctx.activeWorkspaceExecutionHostId ||
      ctx.activeWorkspaceExecutionHostId === projectBot.bot.hostId)
  )
  return {
    projectBot,
    isActive,
    surfaceAttributes: {
      'aria-current': isActive ? 'page' : undefined,
      'data-worktree-card-surface': 'true',
      'data-worktree-card-v2': '',
      'data-worktree-card-active': isActive ? 'primary' : undefined,
      'data-project-bot-header': projectBot.bot.id
    },
    surfaceClassName: isActive
      ? 'ml-1 w-[calc(100%-0.25rem)] rounded-lg border border-transparent'
      : 'ml-1 w-[calc(100%-0.25rem)] rounded-lg border border-transparent worktree-sidebar-card-hover',
    paddingInsetOffset: 5
  }
}

/** Opens a Project header's bound Project Bot Home Chat directly. */
export function openProjectBotFromHeader(bot: Bot, onOpened?: () => void): void {
  void openBotHomeTab(bot)
    .then((opened) => {
      if (opened) {
        onOpened?.()
      }
    })
    .catch((error: unknown) => {
      toast.error(errorMessage(error))
    })
}

/** Shows the Project Bot's Needs-you badge and subtle running/failed/unread/paused state on the Project header. */
export function RepoHeaderProjectBotBadge({
  bot,
  home
}: {
  bot: Bot
  home: FolderWorkspace
}): React.JSX.Element | null {
  const t = useTranslate()
  const offline = useBotHostOffline(bot.hostId)
  const workspaceId = folderWorkspaceKey(home.id)
  const homeStatus = useBotHomeStatus(bot, workspaceId)
  const published = usePublishedBotNeedsYou(bot)
  const listedItems = useListedBotItemsNeedingOwner(bot)
  const pairedServerAsk = useBotPairedServerAsk(bot)

  if (offline) {
    const offlineLabel = t('sidebar.cardSlot.offlineLabel', 'Host offline')
    return (
      <span
        role="img"
        aria-label={offlineLabel}
        title={offlineLabel}
        className="inline-flex shrink-0 items-center text-muted-foreground/70"
      >
        <Unplug className="size-3 shrink-0" aria-hidden="true" />
      </span>
    )
  }

  const count = botAttentionCount(published, listedItems, pairedServerAsk, 0)
  const statusMark = renderHeaderStatusMark(homeStatus, Boolean(bot.paused), home.isUnread, t)
  if (count === 0 && !statusMark) {
    return null
  }
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      {count > 0 ? <BotNeedsYouBadge count={count} className="mr-0" /> : null}
      {statusMark}
    </span>
  )
}

function renderHeaderStatusMark(
  homeStatus: ReturnType<typeof useBotHomeStatus>,
  paused: boolean,
  isUnread: boolean,
  t: ReturnType<typeof useTranslate>
): React.JSX.Element | null {
  if (homeStatus === 'working') {
    const label = t('sidebar.cardSlot.working', 'Working')
    return (
      <span
        role="img"
        aria-label={label}
        title={label}
        className="inline-flex shrink-0 items-center"
      >
        <CardWorkingSpinner />
      </span>
    )
  }
  if (homeStatus === 'monitoring') {
    const label = t('sidebar.cardSlot.monitoring', 'Monitoring')
    return (
      <span
        role="img"
        aria-label={label}
        title={label}
        className="inline-flex shrink-0 items-center"
      >
        <Activity className="size-3 text-agent-working-text" strokeWidth={2.4} aria-hidden="true" />
      </span>
    )
  }
  if (homeStatus === 'failed') {
    const label = t('sidebar.cardSlot.failedLabel', 'Last turn failed')
    return (
      <span
        role="img"
        aria-label={label}
        title={label}
        className="inline-flex shrink-0 items-center text-destructive"
      >
        <CircleX className="size-3 shrink-0" aria-hidden="true" />
      </span>
    )
  }
  if (paused) {
    const label = t('bots.row.paused', 'Paused')
    return (
      <span
        role="img"
        aria-label={label}
        title={label}
        className="inline-flex shrink-0 items-center text-muted-foreground"
      >
        <Pause className="size-3 shrink-0" aria-hidden="true" />
      </span>
    )
  }
  if (isUnread) {
    const label = t('sidebar.cardSlot.unread', 'Unread result')
    return (
      <span
        role="img"
        aria-label={label}
        title={label}
        className="inline-flex shrink-0 items-center"
      >
        <StatusIndicator status="unconfirmed" />
      </span>
    )
  }
  return null
}
