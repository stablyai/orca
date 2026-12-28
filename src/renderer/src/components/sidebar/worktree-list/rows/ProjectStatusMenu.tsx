import { ListFilter } from 'lucide-react'
import { useContext } from 'react'
import { toast } from 'sonner'
import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAllOfferedWorkspaceStatuses } from '../../workspace-status/presentation/use-workspace-board-statuses'
import { translateWorkspaceBoardStatusLabel } from '../../workspace-status/presentation/workspace-board-status-label'
import { getWorkspaceStatusVisualMeta } from '../../workspace-status/presentation/workspace-status'
import { ProjectStatusFilteringEnabled } from '../listing/project-status-filter'
import {
  setProjectStatusVisibility,
  useProjectStatusPreferences
} from '../listing/project-status-preferences'

export function HiddenStatusCount({ projectKey }: { projectKey: string }) {
  const enabled = useContext(ProjectStatusFilteringEnabled)
  const t = useTranslate()
  const hidden = useProjectStatusPreferences().get(projectKey)
  const statuses = useAllOfferedWorkspaceStatuses()
  const number = hidden ? statuses.filter((status) => hidden.has(status.id)).length : 0
  return enabled && number ? (
    <span className="shrink-0 text-xs font-normal text-muted-foreground">
      {t('sidebar.projectStatuses.hidden', '{{number}} hidden', { number })}
    </span>
  ) : null
}

export function ProjectStatusMenu({ projectKey }: { projectKey: string }) {
  const t = useTranslate()
  const hidden = useProjectStatusPreferences().get(projectKey)
  const statuses = useAllOfferedWorkspaceStatuses()
  if (!useContext(ProjectStatusFilteringEnabled)) {
    return null
  }
  function save(status?: { id: string; visible: boolean }) {
    if (!setProjectStatusVisibility(projectKey, status)) {
      toast.error(t('sidebar.workspaceChangeNotSaved', "Couldn't save the change. Try again."))
    }
  }
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <ListFilter className="size-3.5" />
        {t('sidebar.projectStatuses.title', 'Show by status')}
        <HiddenStatusCount projectKey={projectKey} />
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent scrollable>
        {statuses.map((status) => {
          const meta = getWorkspaceStatusVisualMeta(status, t)
          return (
            <DropdownMenuCheckboxItem
              key={status.id}
              checked={!hidden?.has(status.id)}
              onSelect={(event) => event.preventDefault()}
              onCheckedChange={(checked) => save({ id: status.id, visible: checked === true })}
            >
              <meta.icon className={cn('size-3.5', meta.tone)} />
              {translateWorkspaceBoardStatusLabel(status, t)}
            </DropdownMenuCheckboxItem>
          )
        })}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!hidden?.size} onSelect={() => save()}>
          {t('sidebar.projectStatuses.reset', 'Show all statuses')}
        </DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
