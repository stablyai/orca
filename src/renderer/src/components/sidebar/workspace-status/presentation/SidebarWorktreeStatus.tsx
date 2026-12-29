import { getWorkspaceStatus } from '#shared/workspace/status/workspace-statuses'
import type { Worktree } from '#shared/worktree/types'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectWorkspaceStatusesForHost } from '@/store/workspaces/status/host-workspace-status-columns'
import { translateWorkspaceBoardStatusLabel } from './workspace-board-status-label'
import { getWorkspaceStatusVisualMeta } from './workspace-status'

export function SidebarWorktreeStatus({ worktree }: { worktree: Worktree }) {
  const t = useTranslate()
  const status = useAppStoreFields(
    ['groupBy', 'workspaceStatuses', 'hostWorkspaceStatuses', 'removedRuntimeEnvironmentIds'],
    (state) => {
      if (state.groupBy === 'workspace-status') {
        return null
      }
      const statuses = selectWorkspaceStatusesForHost(state, worktree)
      const id = getWorkspaceStatus(worktree, statuses)
      return statuses.find((item) => item.id === id)
    }
  )
  if (!status) {
    return null
  }
  const label = translateWorkspaceBoardStatusLabel(status, t)
  const meta = getWorkspaceStatusVisualMeta(status, t)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          aria-label={label}
          tabIndex={0}
          className="inline-flex size-5 shrink-0 items-center justify-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <meta.icon className={cn('size-3.5 [&>circle[stroke]]:fill-none', meta.tone)} />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
