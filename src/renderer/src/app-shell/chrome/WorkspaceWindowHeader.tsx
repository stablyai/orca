import { useMemo } from 'react'
import { ArrowLeft, Folder, GitBranch, MoreHorizontal, Settings } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { SidebarToggleIcon } from '@/components/icons/SidebarToggleIcon'
import { RepoMark } from '@/components/repo/RepoMark'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { AgentStateDot, agentStateLabel } from '@/components/agent/status/AgentStateDot'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { botHostDownText } from '@/components/bots/BotRowActivityLine'
import { useWorktreeAgentRows } from '@/components/sidebar/workspace-card/activity/useWorktreeAgentRows'
import { useBots } from '@/lib/bot-catalog'
import { useBotHostDown } from '@/lib/bot-host-views'
import { cn } from '@/lib/class-names'
import { useShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { resolveRowProgramStatus } from '@/lib/program-status/agent-row-presentation'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import {
  currentWindowKey,
  focusWindowByKey,
  isBotWindow,
  primaryClaimForCurrentWindow,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { agentRowDisplayDotState } from '../../../../shared/agent-row-dot-state'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { resolveWorkspaceMembershipRoots } from '../../../../shared/window-ownership/project-membership-roots'
import {
  claimedBotHomesOf,
  hasMembershipClaim,
  MAIN_WINDOW_KEY,
  type BotWindowClaim
} from '../../../../shared/window-ownership/window-claims'
import { parentWindowKeyOfClaim } from '../../../../shared/window-ownership/window-owner-resolution'
import { getFolderWorkspaceWorktree } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { hasCustomTitleBar } from './app-window-chrome'
import { RightSidebarToggle } from './RightSidebarToggle'
import {
  useMoveBackAction,
  useWorkspaceHeaderIdentity,
  WindowHeaderLeadingChrome,
  type SingleWorkspaceHeaderLayout
} from './single-workspace-window-chrome'

const MAX_HEADER_AGENT_CHIPS = 3

function WorkspaceHeaderAgentChips({
  worktreeId
}: {
  worktreeId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const rows = useWorktreeAgentRows(worktreeId)
  const visibleRows = useMemo(() => rows.filter((row) => row.rowSource !== 'subagent'), [rows])
  if (visibleRows.length === 0) {
    return null
  }
  const shown = visibleRows.slice(0, MAX_HEADER_AGENT_CHIPS)
  const overflow = visibleRows.length - shown.length
  const summary = visibleRows
    .map((row) => {
      const { dotStateOverride } = resolveRowProgramStatus(row)
      const dotState = dotStateOverride ?? agentRowDisplayDotState(row)
      return agentStateLabel(dotState, t)
    })
    .join(' · ')

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          className="titlebar-no-drag flex items-center gap-1.5 shrink-0 ml-1.5"
          data-testid="workspace-window-agent-status"
        >
          {shown.map((row) => {
            const { dotStateOverride } = resolveRowProgramStatus(row)
            const dotState = dotStateOverride ?? agentRowDisplayDotState(row)
            return (
              <span key={row.paneKey} className="inline-flex items-center gap-1">
                <AgentStateDot state={dotState} size="sm" title={null} />
                <AgentTypeIcon agentType={row.agentType} size={12} />
              </span>
            )
          })}
          {overflow > 0 ? (
            <span className="text-2xs text-muted-foreground tabular-nums">+{overflow}</span>
          ) : null}
        </div>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {summary}
      </TooltipContent>
    </Tooltip>
  )
}

function BotSlimHeaderIdentity({
  claim,
  activeWorktreeId,
  workerLabel
}: {
  claim: BotWindowClaim | null
  activeWorktreeId: string | null
  workerLabel: string
}): React.JSX.Element {
  const t = useTranslate()
  const bots = useBots(true)
  const bot = useMemo(
    () =>
      claim
        ? (bots.find((entry) => entry.id === claim.botId && entry.hostId === claim.hostId) ??
          bots.find(
            (entry) =>
              entry.hostId === claim.hostId &&
              folderWorkspaceKey(entry.folderWorkspaceId) === claim.homeWorkspaceKey
          ) ??
          null)
        : null,
    [bots, claim]
  )
  const down = useBotHostDown(bot?.hostId ?? claim?.hostId ?? LOCAL_EXECUTION_HOST_ID)
  const offline = down !== null
  const viewingWorker = Boolean(
    claim && activeWorktreeId && activeWorktreeId !== claim.homeWorkspaceKey && workerLabel
  )
  return (
    <div className="flex items-center gap-1.5 min-w-0" data-testid="bot-window-slim-identity">
      {bot ? (
        <BotAvatar
          bot={bot}
          className={cn('size-5 rounded-md text-2xs', (bot.paused || offline) && 'opacity-60')}
        />
      ) : null}
      <span className="truncate max-w-48 text-xs font-semibold text-foreground">
        {bot?.name ?? t('sidebar.botWindow.loadingBot', 'Bot')}
      </span>
      {offline ? (
        <span className="shrink-0 text-2xs text-muted-foreground">
          · {botHostDownText(t, down)}
        </span>
      ) : bot?.paused ? (
        <span className="shrink-0 text-2xs text-muted-foreground">
          · {t('bots.row.paused', 'Paused')}
        </span>
      ) : null}
      {viewingWorker ? (
        <span className="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
          <GitBranch className="size-3 shrink-0" aria-hidden />
          <span className="truncate">{workerLabel}</span>
        </span>
      ) : null}
    </div>
  )
}

/** Slim top header for a popped-out workspace window, or a bot window with its sidebar hidden. */
export function WorkspaceWindowHeader({
  layout
}: {
  layout: SingleWorkspaceHeaderLayout
}): React.JSX.Element {
  const t = useTranslate()
  const botWindow = isBotWindow()
  const toggleSidebar = useAppStore((s) => s.toggleSidebar)
  const leftSidebarShortcutLabel = useShortcutLabel('sidebar.left.toggle')
  const { movingBack, moveBack: handleMoveBack } = useMoveBackAction()
  const snapshot = useWindowOwnershipSnapshot()
  const claim = primaryClaimForCurrentWindow(snapshot)
  const botClaim = claim?.kind === 'bot' ? claim : null
  const activeWorktreeId = useAppStore((s) => s.activeWorktreeId)
  const activeExecutionHostId = useAppStore((s) => s.activeWorkspaceExecutionHostId)
  const worktreesByRepo = useAppStore(selectWorktreesByRepo)
  const folderWorkspaces = useAppStore(selectFolderWorkspaces)
  const worktreeLineageById = useAppStore((s) => s.worktreeLineageById)

  const workspaceKey = (claim?.kind === 'workspace' ? claim.workspaceKey : null) ?? activeWorktreeId
  const hostId = (claim?.kind === 'workspace' ? claim.hostId : null) ?? activeExecutionHostId
  const { isFolder, repo, workspaceLabel } = useWorkspaceHeaderIdentity(workspaceKey, hostId)

  const parentWindowKind = useMemo(() => {
    if (!claim || claim.kind === 'bot' || !hasMembershipClaim(snapshot.claims)) {
      return null
    }
    const thisKey = currentWindowKey()
    const botHomes = claimedBotHomesOf(snapshot.claims)
    const rows = [
      ...Object.values(worktreesByRepo).flat(),
      ...(botHomes.size > 0
        ? folderWorkspaces.map((folder) => getFolderWorkspaceWorktree(folder))
        : [])
    ]
    const roots = resolveWorkspaceMembershipRoots(
      { rows, lineageById: worktreeLineageById },
      botHomes
    )
    const parentKey = parentWindowKeyOfClaim(claim, snapshot.claims, roots, thisKey)
    if (!parentKey || parentKey === MAIN_WINDOW_KEY) {
      return null
    }
    const parentEntry = snapshot.claims.find((entry) => entry.windowKey === parentKey)
    return parentEntry?.claims[0]?.kind ?? 'project'
  }, [claim, folderWorkspaces, snapshot, worktreeLineageById, worktreesByRepo])

  const moveBackDestinationLabel =
    parentWindowKind === 'bot'
      ? t('window.workspaceHeader.moveBackToBot', 'Move back to bot window')
      : parentWindowKind === 'project'
        ? t('window.workspaceHeader.moveBackToProject', 'Move back to project window')
        : t('window.workspaceHeader.moveBackToMain', 'Move back to main window')

  return (
    <header className="titlebar w-full shrink-0 pr-2" data-testid="workspace-window-header">
      <div className="flex h-full min-w-0 flex-1 items-center gap-2">
        <WindowHeaderLeadingChrome isFullScreen={layout.isFullScreen} />

        {botWindow ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                className="sidebar-toggle titlebar-no-drag"
                onClick={toggleSidebar}
                aria-label={t('auto.App.e4b9e7dff7', 'Toggle sidebar')}
                {...keepPaneFocusPressProps}
              >
                <SidebarToggleIcon side="left" size={16} />
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6}>
              {t('auto.App.ce37cf5279', 'Toggle sidebar ({{value0}})', {
                value0: leftSidebarShortcutLabel
              })}
            </TooltipContent>
          </Tooltip>
        ) : null}

        {botWindow ? (
          <BotSlimHeaderIdentity
            claim={botClaim}
            activeWorktreeId={activeWorktreeId}
            workerLabel={workspaceLabel}
          />
        ) : (
          <div className="flex items-center gap-1.5 min-w-0">
            {isFolder ? (
              <>
                <Folder className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate text-xs font-semibold text-foreground">
                  {workspaceLabel}
                </span>
              </>
            ) : (
              <>
                {repo ? <RepoMark repo={repo} size="sm" /> : null}
                {repo ? (
                  <span className="truncate max-w-40 text-xs font-semibold text-foreground">
                    {repo.displayName}
                  </span>
                ) : null}
                {workspaceLabel ? (
                  <span className="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
                    <GitBranch className="size-3 shrink-0" aria-hidden />
                    <span className="truncate">{workspaceLabel}</span>
                  </span>
                ) : null}
              </>
            )}
            {workspaceKey ? <WorkspaceHeaderAgentChips worktreeId={workspaceKey} /> : null}
          </div>
        )}
        <div className="flex-1 min-w-4" />
      </div>

      <div className="titlebar-no-drag flex shrink-0 items-center gap-1.5">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="outline"
              size="xs"
              disabled={movingBack}
              onClick={handleMoveBack}
              data-testid="workspace-window-move-back"
              {...keepPaneFocusPressProps}
            >
              <ArrowLeft className="size-3" aria-hidden />
              <span>{t('window.workspaceHeader.moveBack', 'Move back')}</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {moveBackDestinationLabel}
          </TooltipContent>
        </Tooltip>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t('window.workspaceHeader.moreActions', 'Window actions')}
              data-testid="workspace-window-more-menu"
              {...keepPaneFocusPressProps}
            >
              <MoreHorizontal className="size-3.5" aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" sideOffset={6}>
            <DropdownMenuItem disabled={movingBack} onSelect={handleMoveBack}>
              <ArrowLeft className="size-3.5" aria-hidden />
              {moveBackDestinationLabel}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => {
                void focusWindowByKey(MAIN_WINDOW_KEY)
              }}
            >
              {t('window.workspaceHeader.showMainWindow', 'Show Main Window')}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => {
                window.api.ui.openSettings()
              }}
            >
              <Settings className="size-3.5" aria-hidden />
              {t('menu.settings', 'Settings')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        {layout.showRightSidebarControls && !layout.rightSidebarOpen ? (
          <RightSidebarToggle />
        ) : null}
        {hasCustomTitleBar ? <div className="window-controls-titlebar-spacer" /> : null}
      </div>
    </header>
  )
}
