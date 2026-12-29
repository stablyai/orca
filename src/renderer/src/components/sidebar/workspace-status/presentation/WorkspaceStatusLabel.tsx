import { TruncatedSidebarLabel } from '@/components/ui/truncated-sidebar-label'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { WorkspaceStatusDefinition } from '#shared/worktree/types'
import { getWorkspaceStatusVisualMeta } from './workspace-status'
import { translateWorkspaceBoardStatusLabel } from './workspace-board-status-label'

/** A workspace's board status on its sidebar card: the lane's icon and name. */
export function WorkspaceStatusLabel({
  status
}: {
  status: WorkspaceStatusDefinition
}): React.JSX.Element {
  const t = useTranslate()
  const meta = getWorkspaceStatusVisualMeta(status, t)
  return (
    <span
      data-worktree-card-workspace-status={status.id}
      className="inline-flex max-w-[50%] min-w-3 shrink-0 items-center gap-1"
    >
      <meta.icon className={cn('size-3 shrink-0', meta.tone)} />
      <TruncatedSidebarLabel text={translateWorkspaceBoardStatusLabel(status, t)} variant="meta" />
    </span>
  )
}
