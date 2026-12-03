import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react'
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
import { RepoMark } from '@/components/repo/RepoMark'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { AgentStateDot, agentStateLabel } from '@/components/agent/status/AgentStateDot'
import { useWorktreeAgentRows } from '@/components/sidebar/workspace-card/activity/useWorktreeAgentRows'
import { resolveRowProgramStatus } from '@/lib/program-status/agent-row-presentation'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import {
  currentWindowKey,
  focusWindowByKey,
  getWindowOwnershipSnapshot,
  primaryClaimForCurrentWindow,
  releaseWindowItem,
  subscribeWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { agentRowDisplayDotState } from '../../../../shared/agent-row-dot-state'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { resolveProjectMembershipRoots } from '../../../../shared/window-ownership/project-membership-roots'
import { hasProjectClaim, MAIN_WINDOW_KEY } from '../../../../shared/window-ownership/window-claims'
import { parentWindowKeyOfClaim } from '../../../../shared/window-ownership/window-owner-resolution'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import logo from '../../../../../resources/logo.svg'
import { hasCustomTitleBar, hasMacTrafficLights } from './app-window-chrome'
import { RightSidebarToggle } from './RightSidebarToggle'
import type { AppChromeLayout } from './use-app-chrome-layout'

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

/** Slim top header for a popped-out workspace window: workspace identity, live status, and Move back. */
export function WorkspaceWindowHeader({ layout }: { layout: AppChromeLayout }): React.JSX.Element {
  const t = useTranslate()
  const [movingBack, setMovingBack] = useState(false)
  const movingBackRef = useRef(false)
  const snapshot = useSyncExternalStore(
    subscribeWindowOwnershipSnapshot,
    getWindowOwnershipSnapshot,
    getWindowOwnershipSnapshot
  )
  const claim = primaryClaimForCurrentWindow(snapshot)
  const activeWorktreeId = useAppStore((s) => s.activeWorktreeId)
  const activeExecutionHostId = useAppStore((s) => s.activeWorkspaceExecutionHostId)
  const repos = useAppStore((s) => s.repos)
  const folderWorkspaces = useAppStore(selectFolderWorkspaces)
  const worktreesByRepo = useAppStore(selectWorktreesByRepo)

  const workspaceKey = (claim?.kind === 'workspace' ? claim.workspaceKey : null) ?? activeWorktreeId
  const hostId = (claim?.kind === 'workspace' ? claim.hostId : null) ?? activeExecutionHostId
  const parsedScope = workspaceKey ? parseWorkspaceKey(workspaceKey) : null
  const isFolder = parsedScope?.type === 'folder'

  const folder = useMemo(() => {
    if (!isFolder || !parsedScope) {
      return null
    }
    return (
      folderWorkspaces.find(
        (item) =>
          item.id === parsedScope.folderWorkspaceId &&
          (!hostId || !item.executionHostId || item.executionHostId === hostId)
      ) ??
      folderWorkspaces.find((item) => item.id === parsedScope.folderWorkspaceId) ??
      null
    )
  }, [folderWorkspaces, hostId, isFolder, parsedScope])

  const worktree = useAppStore((s) => {
    if (!workspaceKey || isFolder) {
      return null
    }
    return findKnownWorktreeById(s, workspaceKey, hostId ?? undefined) ?? null
  })

  const repo = useMemo(() => {
    if (isFolder || !workspaceKey) {
      return null
    }
    const repoId =
      worktree?.repoId ??
      (workspaceKey.includes('::') ? getRepoIdFromWorktreeId(workspaceKey) : null)
    if (!repoId) {
      return null
    }
    return (
      repos.find(
        (candidate) =>
          candidate.id === repoId && (!hostId || getRepoExecutionHostId(candidate) === hostId)
      ) ??
      repos.find((candidate) => candidate.id === repoId) ??
      null
    )
  }, [hostId, isFolder, repos, workspaceKey, worktree?.repoId])

  const returnsToProjectWindow = useMemo(() => {
    if (!claim || !hasProjectClaim(snapshot.claims)) {
      return false
    }
    const thisKey = currentWindowKey()
    const roots = resolveProjectMembershipRoots({
      rows: Object.values(worktreesByRepo).flat()
    })
    const parentKey = parentWindowKeyOfClaim(claim, snapshot.claims, roots, thisKey)
    return parentKey !== undefined && parentKey !== MAIN_WINDOW_KEY
  }, [claim, snapshot, worktreesByRepo])

  const moveBackDestinationLabel = returnsToProjectWindow
    ? t('window.workspaceHeader.moveBackToProject', 'Move back to project window')
    : t('window.workspaceHeader.moveBackToMain', 'Move back to main window')

  const workspaceLabel = isFolder
    ? (folder?.name ?? parsedScope?.folderWorkspaceId ?? '')
    : (worktree ? resolveWorktreeDisplayName(worktree) : '') || workspaceKey || ''

  const handleMoveBack = useCallback(() => {
    if (movingBackRef.current) {
      return
    }
    movingBackRef.current = true
    setMovingBack(true)
    void releaseWindowItem(currentWindowKey())
      .catch((error: unknown) => {
        console.warn('[ownership] Move back failed:', error)
      })
      .finally(() => {
        movingBackRef.current = false
        setMovingBack(false)
      })
  }, [])

  return (
    <header className="titlebar w-full shrink-0 pr-2" data-testid="workspace-window-header">
      <div className="flex h-full min-w-0 flex-1 items-center gap-2">
        {hasMacTrafficLights && !layout.isFullScreen ? (
          <div className="titlebar-traffic-light-pad" />
        ) : hasCustomTitleBar ? (
          <div className="flex h-full items-center shrink-0">
            <img src={logo} alt="" aria-hidden className="titlebar-logo" />
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  className="titlebar-icon-button"
                  aria-label={t('auto.App.8b0b8eb54f', 'Application menu')}
                  onClick={() => window.api.ui.popupMenu()}
                  {...keepPaneFocusPressProps}
                >
                  <MoreHorizontal size={14} />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={6}>
                {t('auto.App.8b0b8eb54f', 'Application menu')}
              </TooltipContent>
            </Tooltip>
          </div>
        ) : (
          <div className="pl-3 shrink-0" />
        )}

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
