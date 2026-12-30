import React, { useMemo, useState } from 'react'
import { Activity, CircleX, Pause, Unplug } from 'lucide-react'
import { toast } from 'sonner'
import { ActivityThreadHoverCardRoot } from '@/components/activity/thread-preview/activity-thread-hover-card-root'
import { BotUpNextCount } from '@/components/bots/automations/BotUpNextCount'
import { UsageLimitStopMark } from '@/components/bots/core/BotUsageLimitMark'
import { useBotHomeStatus } from '@/components/bots/home-chat/use-bot-home-status'
import { BotNeedsYouBadge } from '@/components/bots/needs-you/BotNeedsYouBadge'
import { revealBotHome } from '@/components/bots/needs-you/BotHoverNeedsYou'
import { BotHoverDetails, useBotRowDetails } from '@/components/bots/sidebar/rows/BotHoverDetails'
import {
  useBotStatusWorkerWorkspaces,
  useLiveWorkspaceStatuses
} from '@/components/bots/work/use-bot-worker-statuses'
import { HoverCardContent } from '@/components/ui/hover-card'
import { useTranslate } from '@/i18n/use-translate'
import { openBotHomeTab } from '@/lib/bot-catalog'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useBotUpNextUnseen } from '@/lib/bot-up-next-unseen'
import { cn } from '@/lib/class-names'
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { WorktreeCardNotificationsMutedBadge } from '../../workspace-card/identity/WorktreeCardNotificationsMutedBadge'
import StatusIndicator from '../../workspace-card/surface/StatusIndicator'
import { CardWorkingSpinner } from '../../workspace-card/slots/WorktreeCardSlot'
import type { Bot } from '#shared/bot-types'
import {
  rollUpProjectBotHeaderStatus,
  selectProjectBotHeaderRollupWorktrees
} from '#shared/bots/workspaces/project-bot'
import { errorMessage } from '#shared/errors/error-message'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { GroupHeaderRow } from '#shared/sidebar-list/row-types'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { WorktreeStatus } from '#shared/worktree/row-display/worktree-status-rollup'
import type { Worktree } from '#shared/worktree/types'
import { getHeaderProjectBot, type ProjectBotHeaderBinding } from '../listing/render-row'
import type { SectionHeaderRowContext } from './section-header-row-context'

const EMPTY_WORKTREES_BY_REPO: Readonly<Record<string, readonly Worktree[]>> = {}
const WORKTREE_LOOKUP_FIELDS = ['worktreesByRepo'] as const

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
  const homeWorkspaceId = folderWorkspaceKey(projectBot.home.id)
  const isActive = Boolean(
    !projectBot.subChatActive &&
    ctx.activeWorktreeId &&
    physicalWorkspaceOf(ctx.activeWorktreeId) === homeWorkspaceId &&
    (!ctx.activeWorkspaceExecutionHostId ||
      ctx.activeWorkspaceExecutionHostId === projectBot.bot.hostId)
  )
  return {
    projectBot,
    isActive,
    surfaceAttributes: {
      'aria-current': isActive ? 'page' : undefined,
      'data-worktree-card-surface': 'true',
      'data-worktree-card-v2-active-paint': ctx.v2ActivePaint ? '' : undefined,
      'data-worktree-card-active': isActive ? 'primary' : undefined,
      'data-worktree-id': homeWorkspaceId,
      'data-worktree-host-identity': composeWorktreeHostIdentity(
        projectBot.bot.hostId,
        homeWorkspaceId
      ),
      'data-worktree-row-key': row.key,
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

function openProjectBotHomePanelFromHeader(bot: Bot, onOpened?: () => void): void {
  openProjectBotFromHeader(bot, () => {
    onOpened?.()
    revealBotHome(bot)
  })
}

/** Wraps a Project Bot header with native BotHoverDetails and paused/offline dimming. */
export function ProjectBotHeaderHoverWrapper({
  bot,
  home,
  onOpened,
  children
}: {
  bot: Bot
  home: FolderWorkspace
  onOpened?: () => void
  children: React.ReactElement
}): React.JSX.Element {
  const [hoverOpen, setHoverOpen] = useState(false)
  const [keyboardFocus, setKeyboardFocus] = useState(false)
  const offline = useBotHostOffline(bot.hostId)
  const dimmed = bot.paused || offline

  return (
    <ActivityThreadHoverCardRoot
      open={hoverOpen}
      onOpenChange={setHoverOpen}
      closeDelay={120}
      trigger={
        <div
          className={cn('min-w-0', dimmed && 'opacity-60')}
          onContextMenuCapture={() => setHoverOpen(false)}
          onFocus={(event) => setKeyboardFocus(event.target.matches(':focus-visible'))}
          onBlur={() => setKeyboardFocus(false)}
        >
          {children}
        </div>
      }
    >
      <HoverCardContent
        side="right"
        align="start"
        sideOffset={8}
        variant="workspace-details"
        onClick={(event) => event.stopPropagation()}
      >
        {hoverOpen ? (
          <ProjectBotHeaderHoverBody
            bot={bot}
            home={home}
            keyboardFocus={keyboardFocus}
            onOpenHome={() => {
              setHoverOpen(false)
              openProjectBotHomePanelFromHeader(bot, onOpened)
            }}
          />
        ) : null}
      </HoverCardContent>
    </ActivityThreadHoverCardRoot>
  )
}

function ProjectBotHeaderHoverBody({
  bot,
  home,
  keyboardFocus,
  onOpenHome
}: {
  bot: Bot
  home: FolderWorkspace
  keyboardFocus: boolean
  onOpenHome: () => void
}): React.JSX.Element {
  const details = useBotRowDetails(bot, home)
  return (
    <BotHoverDetails
      bot={bot}
      details={details}
      showHostOnFocus={keyboardFocus}
      onOpenHome={onOpenHome}
    />
  )
}

/** Shows the Project Bot's Needs-you badge, live/paused/limit/unread state, muted badge, and hidden/collapsed worktree roll-up. */
export function RepoHeaderProjectBotBadge({
  bot,
  home,
  repoId,
  collapsed = false
}: {
  bot: Bot
  home: FolderWorkspace
  repoId?: string
  collapsed?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const workspaceId = folderWorkspaceKey(home.id)
  const offline = useBotHostOffline(bot.hostId)
  const hideBotCreatedWorkspaces = useAppStoreKey('hideBotCreatedWorkspaces') !== false
  const homeStatus = useBotHomeStatus(bot, workspaceId)
  const upNextNew = useBotUpNextUnseen(offline ? null : bot)

  // Roll up hidden private worker worktrees always (matching native BotRow foldedStatus), plus all Project worktrees when collapsed.
  const workerWorktrees = useBotStatusWorkerWorkspaces(offline ? null : bot, home)
  const worktreesByRepo = useAppStoreFieldsWhen(
    collapsed && Boolean(repoId),
    WORKTREE_LOOKUP_FIELDS,
    selectWorktreesByRepo,
    EMPTY_WORKTREES_BY_REPO
  )
  const projectWorktrees = useMemo(
    () => (collapsed && repoId ? (worktreesByRepo[repoId] ?? []) : []),
    [collapsed, repoId, worktreesByRepo]
  )
  const { worktrees: rolledUpWorktrees, hiddenWorkerIds } = useMemo(
    () =>
      selectProjectBotHeaderRollupWorktrees({
        workerWorktrees,
        projectWorktrees,
        collapsed,
        hideBotCreatedWorkspaces
      }),
    [workerWorktrees, projectWorktrees, collapsed, hideBotCreatedWorkspaces]
  )
  const rolledUpWorktreeIds = useMemo(
    () => rolledUpWorktrees.map((wt) => wt.id),
    [rolledUpWorktrees]
  )
  const rolledUpStatuses = useLiveWorkspaceStatuses(rolledUpWorktreeIds)
  const rollup = useMemo(
    () =>
      rolledUpWorktrees.length > 0
        ? rollUpProjectBotHeaderStatus({
            worktrees: rolledUpWorktrees,
            statuses: rolledUpStatuses,
            hiddenWorkerIds
          })
        : { status: null, unread: false, hiddenWorkerAsks: 0 },
    [rolledUpWorktrees, rolledUpStatuses, hiddenWorkerIds]
  )

  const details = useBotRowDetails(bot, home, {
    asks: Number(homeStatus === 'permission') + rollup.hiddenWorkerAsks
  })
  const { status, limit } = details

  if (offline) {
    const offlineLabel = t('sidebar.cardSlot.offlineLabel', 'Host offline')
    return (
      <span className="inline-flex shrink-0 items-center gap-1">
        <WorktreeCardNotificationsMutedBadge worktreeId={workspaceId} />
        <span
          role="img"
          aria-label={offlineLabel}
          title={offlineLabel}
          className="inline-flex shrink-0 items-center text-muted-foreground/70"
        >
          <Unplug className="size-3 shrink-0" aria-hidden="true" />
        </span>
      </span>
    )
  }

  const count = details.attentionCount
  const effectiveStatus = mergeHeaderStatus(status, homeStatus, rollup.status)
  const isUnread = home.isUnread || rollup.unread
  const statusMark = renderHeaderStatusMark(effectiveStatus, limit, isUnread, count, t)
  const pausedMark = bot.paused ? (
    <span
      role="img"
      aria-label={t('bots.row.paused', 'Paused')}
      title={t('bots.row.paused', 'Paused')}
      className="inline-flex shrink-0 items-center text-muted-foreground"
    >
      <Pause className="size-3 shrink-0" aria-hidden="true" />
    </span>
  ) : null

  return (
    <span className="inline-flex shrink-0 items-center gap-1 empty:hidden">
      <WorktreeCardNotificationsMutedBadge worktreeId={workspaceId} />
      {count > 0 ? <BotNeedsYouBadge count={count} className="mr-0" /> : null}
      {upNextNew > 0 ? <BotUpNextCount count={upNextNew} /> : null}
      {pausedMark}
      {statusMark}
    </span>
  )
}

function mergeHeaderStatus(
  botStatus: ReturnType<typeof useBotRowDetails>['status'],
  homeStatus: WorktreeStatus,
  collapsedStatus: WorktreeStatus | null
): WorktreeStatus | null {
  if (
    botStatus === 'permission' ||
    homeStatus === 'permission' ||
    collapsedStatus === 'permission'
  ) {
    return 'permission'
  }
  if (botStatus === 'working' || homeStatus === 'working' || collapsedStatus === 'working') {
    return 'working'
  }
  if (homeStatus === 'monitoring' || collapsedStatus === 'monitoring') {
    return 'monitoring'
  }
  if (homeStatus === 'failed' || collapsedStatus === 'failed') {
    return 'failed'
  }
  return null
}

function renderHeaderStatusMark(
  effectiveStatus: WorktreeStatus | null,
  limit: ReturnType<typeof useBotRowDetails>['limit'],
  isUnread: boolean,
  attentionCount: number,
  t: ReturnType<typeof useTranslate>
): React.JSX.Element | null {
  if (effectiveStatus === 'permission') {
    if (attentionCount > 0) {
      return null
    }
    const label = t('sidebar.cardSlot.needsYouLabel', 'Waiting on you')
    return (
      <span
        role="img"
        aria-label={label}
        title={label}
        className="inline-flex shrink-0 items-center"
      >
        <StatusIndicator status="permission" showTooltip={false} />
      </span>
    )
  }
  if (effectiveStatus === 'working') {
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
  if (effectiveStatus === 'monitoring') {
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
  if (effectiveStatus === 'failed') {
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
  if (limit) {
    return <UsageLimitStopMark stop={limit.stop} className="size-3" />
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
