import React from 'react'
import {
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getWorkspaceStatus } from '#shared/workspace/status/workspace-statuses'
import type { WorkspaceStatusDefinition } from '#shared/worktree/types'
import { getWorkspaceStatusVisualMeta } from '../../workspace-status/presentation/workspace-status'
import { translateWorkspaceBoardStatusLabel } from '../../workspace-status/presentation/workspace-board-status-label'

export default function WorkspaceKanbanDefaultStatusMenu({
  workspaceStatuses
}: {
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
}): React.JSX.Element {
  const t = useTranslate()
  const defaultWorkspaceStatus = useAppStoreKey('defaultWorkspaceStatus')
  const value = getWorkspaceStatus({ workspaceStatus: defaultWorkspaceStatus }, workspaceStatuses)
  const selected = workspaceStatuses.find((status) => status.id === value)
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger className="text-[12px]">
        <span className="shrink-0">
          {t(
            'auto.components.sidebar.WorkspaceKanbanDefaultStatusMenu.label',
            'New workspaces start in'
          )}
        </span>
        <span className="min-w-0 flex-1 truncate text-right text-muted-foreground">
          {selected ? translateWorkspaceBoardStatusLabel(selected) : null}
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent scrollable className="max-w-64">
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={appStoreActions.setDefaultWorkspaceStatus}
        >
          {workspaceStatuses.map((status) => {
            const meta = getWorkspaceStatusVisualMeta(status, t)
            return (
              <DropdownMenuRadioItem key={status.id} value={status.id}>
                <meta.icon aria-hidden="true" className={cn('size-3.5 shrink-0', meta.tone)} />
                <span className="min-w-0 truncate">
                  {translateWorkspaceBoardStatusLabel(status)}
                </span>
              </DropdownMenuRadioItem>
            )
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
