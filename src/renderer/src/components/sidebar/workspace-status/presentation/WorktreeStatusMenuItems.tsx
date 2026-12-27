import {
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { Kanban } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { getWorkspaceStatusVisualMeta } from './workspace-status'
import { translateWorkspaceBoardStatusLabel } from './workspace-board-status-label'
import type { WorkspaceStatusDefinition } from '../../../../../../shared/worktree/types'

type WorktreeStatusChoicesProps = {
  disabled?: boolean
  contextWorkspaceStatus: string
  onAssignWorkspaceStatus: (status: string) => void
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
}

export function WorktreeStatusChoices(props: WorktreeStatusChoicesProps) {
  const t = useTranslate()
  return (
    <DropdownMenuRadioGroup value={props.contextWorkspaceStatus}>
      {props.workspaceStatuses.map((status) => {
        const meta = getWorkspaceStatusVisualMeta(status, t)
        return (
          <DropdownMenuRadioItem
            key={status.id}
            value={status.id}
            disabled={props.disabled}
            onSelect={() => props.onAssignWorkspaceStatus(status.id)}
          >
            <meta.icon className={cn('size-3.5', meta.tone)} />
            {translateWorkspaceBoardStatusLabel(status, t)}
          </DropdownMenuRadioItem>
        )
      })}
    </DropdownMenuRadioGroup>
  )
}

export function WorktreeStatusMenuItems(
  props: WorktreeStatusChoicesProps & {
    deletingContext: boolean
    isMultiContext: boolean
  }
) {
  const t = useTranslate()
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger disabled={props.deletingContext}>
        <Kanban className="size-3.5" />
        {props.isMultiContext
          ? t('auto.components.sidebar.WorktreeContextMenu.56cde9e8e6', 'Move Statuses To')
          : t('auto.components.sidebar.WorktreeContextMenu.84cdbb7e30', 'Move to Status')}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-44">
        <WorktreeStatusChoices {...props} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
