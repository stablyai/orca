import React from 'react'
import { PowerOff } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { DetectedWorktreeListResult } from '../../../../../../shared/worktree/types'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { startWslHostAndReloadProjects } from '@/runtime/hosts/wsl/wsl-host-user-start'
import {
  handleRepoHeaderActionPointerDown,
  stopRepoHeaderKeyboardToggle
} from './header-event-guards'
import { appStoreActions } from '@/store/actions'

type WslDistroNotRunning = NonNullable<DetectedWorktreeListResult['wslDistroStopped']>

/** A stopped distro is a state, not a failure: neutral, with stored rows and a click that may start it. */
export function RepoWslDistroStoppedIndicator({
  repo,
  notRunning,
  hostEnvironmentId
}: {
  repo: Repo
  notRunning: WslDistroNotRunning
  /** Set for a project on a WSL host: the click starts that host, not a local scan. */
  hostEnvironmentId?: string
}): React.JSX.Element {
  const t = useTranslate()
  const fetchWorktrees = appStoreActions.fetchWorktrees
  const [pending, setPending] = React.useState(false)
  const title =
    notRunning.state === 'stopped'
      ? t(
          'auto.components.sidebar.RepoScanUnavailableIndicator.wslStoppedTitle',
          'WSL distro {{value0}} is stopped',
          { value0: notRunning.distro }
        )
      : t(
          'auto.components.sidebar.RepoScanUnavailableIndicator.wslUnverifiableTitle',
          "Couldn't confirm WSL distro {{value0}} is running",
          { value0: notRunning.distro }
        )
  // The click is a user act, so it may start the distro.
  const startAndScan = async (): Promise<void> => {
    if (hostEnvironmentId) {
      // The host's own start boots the distro, reconnects and reloads its projects.
      await startWslHostAndReloadProjects(hostEnvironmentId)
      return
    }
    // Local path: the scan may start the distro; a failed start still re-lists.
    try {
      await window.api.worktrees.scanStartingWslDistro?.({ repoId: repo.id })
    } catch {
      // The re-list below reports the distro's state.
    }
    await fetchWorktrees(repo.id, { executionHostId: getRepoExecutionHostId(repo) })
  }
  // A host project reconnects to its host rather than scanning a local path.
  const startAndScanLabel = hostEnvironmentId
    ? t(
        'auto.components.sidebar.RepoScanUnavailableIndicator.wslHostStartAndReconnect',
        'Start distro and reconnect'
      )
    : t(
        'auto.components.sidebar.RepoScanUnavailableIndicator.wslStartAndScan',
        'Start distro and scan'
      )
  return (
    <TooltipProvider disableHoverableContent={false}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            data-repo-header-action=""
            className={cn(
              'inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] text-muted-foreground',
              pending && 'opacity-60'
            )}
            aria-label={`${title}. ${startAndScanLabel}`}
            aria-busy={pending}
            disabled={pending}
            onKeyDown={stopRepoHeaderKeyboardToggle}
            onPointerDown={handleRepoHeaderActionPointerDown}
            onClick={(event) => {
              event.preventDefault()
              event.stopPropagation()
              setPending(true)
              void startAndScan().finally(() => setPending(false))
            }}
          >
            <PowerOff className="size-3.5" aria-hidden="true" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6} className="max-w-72">
          <div className="space-y-1">
            <div className="font-medium">{title}</div>
            {hostEnvironmentId ? (
              <div className="text-muted-foreground">
                {t(
                  'auto.components.sidebar.RepoScanUnavailableIndicator.wslHostStoppedHint',
                  'Quibo reconnects to this project’s WSL host once the distro runs. Click the icon to start it.'
                )}
              </div>
            ) : (
              <>
                <div className="text-muted-foreground">
                  {t(
                    'auto.components.sidebar.RepoScanUnavailableIndicator.wslRetained',
                    'Showing the worktrees Quibo already knew about. They refresh when Quibo sees the distro running.'
                  )}
                </div>
                <div className="text-muted-foreground">
                  {t(
                    'auto.components.sidebar.RepoScanUnavailableIndicator.wslStartAndScanHint',
                    'Click the icon to start the distro and scan again.'
                  )}
                </div>
              </>
            )}
          </div>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
