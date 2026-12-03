import React, { useMemo } from 'react'
import { AppWindow, ArrowLeft, Eye, MoreHorizontal, Plus, Settings } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { RepoIconGlyph } from '@/components/repo/repo-icon'
import { RepoMark } from '@/components/repo/RepoMark'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import {
  currentWindowKey,
  focusWindowByKey,
  releaseWindowItem,
  useCurrentWindowProjectClaim
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  findProjectWindowRepo,
  openProjectWindowCreateComposer
} from '@/lib/workspace/creation/project-window-create-target'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY } from '../../../../../shared/window-ownership/window-claims'

function resolveRemoteHostLabel(
  hostId: ExecutionHostId,
  sshTargetLabels: ReadonlyMap<string, string>,
  runtimeEnvironments: readonly { readonly id: string; readonly name?: string | null }[]
): string | null {
  if (hostId === LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  const parsed = parseExecutionHostId(hostId)
  if (parsed?.kind === 'ssh') {
    return sshTargetLabels.get(parsed.targetId)?.trim() || parsed.targetId
  }
  if (parsed?.kind === 'runtime') {
    return (
      runtimeEnvironments.find((entry) => entry.id === parsed.environmentId)?.name?.trim() ||
      parsed.environmentId
    )
  }
  return hostId
}

/** Top header inside a project window's sidebar naming the claimed project and its window actions. */
export const ProjectWindowHeader = React.memo(
  function ProjectWindowHeader(): React.JSX.Element | null {
    const t = useTranslate()
    const projectClaim = useCurrentWindowProjectClaim()
    const repos = useAppStore((s) => s.repos)
    const sshTargetLabels = useAppStore((s) => s.sshTargetLabels)
    const runtimeEnvironments = useAppStore((s) => s.runtimeEnvironments)
    const openModal = useAppStore((s) => s.openModal)
    const openSettingsPage = useAppStore((s) => s.openSettingsPage)
    const openSettingsTarget = useAppStore((s) => s.openSettingsTarget)

    const projectRepo = useMemo(
      () => findProjectWindowRepo(repos, projectClaim),
      [repos, projectClaim]
    )
    const remoteHostLabel = useMemo(
      () =>
        projectClaim
          ? resolveRemoteHostLabel(projectClaim.hostId, sshTargetLabels, runtimeEnvironments)
          : null,
      [projectClaim, sshTargetLabels, runtimeEnvironments]
    )

    if (!projectClaim) {
      return <div className="h-9 shrink-0 border-b border-worktree-sidebar-border/70 px-2.5" />
    }

    const projectName = projectRepo?.displayName ?? projectClaim.repoId

    const handleCreateWorkspace = (): void => {
      openProjectWindowCreateComposer('sidebar')
    }

    const handleMoveBack = (): void => {
      void releaseWindowItem(currentWindowKey()).catch((error: unknown) => {
        toast.error(
          error instanceof Error
            ? error.message
            : t('sidebar.windowMenu.moveBackFailed', 'Could not move project back to main window.')
        )
      })
    }

    const handleShowMainWindow = (): void => {
      void focusWindowByKey(MAIN_WINDOW_KEY).catch((error: unknown) => {
        console.warn('[ownership] Focus main window failed:', error)
      })
    }

    const handleOpenProjectSettings = (): void => {
      openSettingsTarget({ pane: 'repo', repoId: projectClaim.repoId })
      openSettingsPage()
    }

    const handleOpenWorktreeVisibility = (): void => {
      openModal('worktree-visibility', {
        repoId: projectClaim.repoId,
        hostId: projectClaim.hostId
      })
    }

    return (
      <div
        data-project-window-header=""
        data-project-window-repo-id={projectClaim.repoId}
        data-project-window-host-id={projectClaim.hostId}
        className="flex h-9 shrink-0 items-center gap-2 border-b border-worktree-sidebar-border/70 px-2.5"
      >
        <div className="flex size-4 shrink-0 items-center justify-center rounded-[4px] text-muted-foreground">
          {projectRepo ? (
            projectRepo.badgeColor ? (
              <RepoMark repo={projectRepo} size="md" />
            ) : (
              <RepoIconGlyph
                repoIcon={projectRepo.repoIcon}
                className="size-4"
                iconClassName="size-3.5"
              />
            )
          ) : (
            <AppWindow className="size-3.5" />
          )}
        </div>

        <div className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span className="min-w-0 truncate text-[13px] font-semibold leading-4 text-worktree-sidebar-foreground">
            {projectName}
          </span>
          {remoteHostLabel ? (
            <span className="shrink-0 truncate text-3xs font-medium text-muted-foreground">
              {remoteHostLabel}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-xs"
                aria-label={t(
                  'sidebar.projectWindow.newWorkspace',
                  'New workspace in {{project}}',
                  {
                    project: projectName
                  }
                )}
                onClick={handleCreateWorkspace}
              >
                <Plus className="size-3.5" strokeWidth={2.25} />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6}>
              {t('sidebar.projectWindow.newWorkspace', 'New workspace in {{project}}', {
                project: projectName
              })}
            </TooltipContent>
          </Tooltip>

          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={t('sidebar.projectWindow.actions', 'Project window actions')}
                  >
                    <MoreHorizontal className="size-3.5" />
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={6}>
                {t('sidebar.projectWindow.actions', 'Project window actions')}
              </TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end" sideOffset={4} className="w-52">
              <DropdownMenuItem onSelect={handleCreateWorkspace}>
                <Plus className="size-3.5" />
                {t('auto.components.sidebar.SidebarHeader.92154beb7e', 'New workspace')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={handleMoveBack}>
                <ArrowLeft className="size-3.5" />
                {t('sidebar.windowMenu.moveBackToMainWindow', 'Move Back to Main Window')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={handleShowMainWindow}>
                <AppWindow className="size-3.5" />
                {t('sidebar.projectWindow.showMainWindow', 'Show Main Window')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={handleOpenWorktreeVisibility}>
                <Eye className="size-3.5" />
                {t('sidebar.projectWindow.manageWorktrees', 'Manage Visible Worktrees')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={handleOpenProjectSettings}>
                <Settings className="size-3.5" />
                {t('sidebar.projectWindow.projectSettings', 'Project Settings')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    )
  }
)
