import { useState } from 'react'
import { toast } from 'sonner'
import { getWorkspaceStatus } from '#shared/workspace/status/workspace-statuses'
import type { Worktree } from '#shared/worktree/types'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { stopNestedWorktreeCardBubble } from '../../worktree-list/rows/header-event-guards'
import { useContextWorkspaceStatuses } from './use-workspace-board-statuses'
import { translateWorkspaceBoardStatusLabel } from './workspace-board-status-label'
import { getWorkspaceStatusVisualMeta } from './workspace-status'
import { WorktreeStatusChoices } from './WorktreeStatusMenuItems'

export function SidebarWorktreeStatus({
  worktree,
  disabled
}: {
  worktree: Worktree
  disabled: boolean
}) {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  const { workspaceStatuses } = useContextWorkspaceStatuses([worktree])
  const id = getWorkspaceStatus(worktree, workspaceStatuses)
  const status = workspaceStatuses.find((item) => item.id === id)
  if (!status) {
    return null
  }
  const label = translateWorkspaceBoardStatusLabel(status, t)
  const meta = getWorkspaceStatusVisualMeta(status, t)

  async function assign(next: string) {
    if (disabled || saving || next === id) {
      return
    }
    setSaving(true)
    try {
      const result = await appStoreActions.updateWorktreeMeta(
        worktree.id,
        { workspaceStatus: next },
        { executionHostId: worktree.hostId ?? 'local' }
      )
      if (!result.ok) {
        toast.error(result.error)
      }
    } catch {
      toast.error(t('auto.store.slices.worktrees.a17f4d2e93', 'Could not update this workspace.'))
    }
    setSaving(false)
  }

  return (
    <span
      className="inline-flex shrink-0"
      onPointerDown={stopNestedWorktreeCardBubble}
      onMouseDown={stopNestedWorktreeCardBubble}
      onClick={stopNestedWorktreeCardBubble}
      onDoubleClick={stopNestedWorktreeCardBubble}
      onAuxClick={stopNestedWorktreeCardBubble}
      onKeyDown={stopNestedWorktreeCardBubble}
    >
      <DropdownMenu modal={false}>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="size-5"
                aria-label={t('sidebar.projectStatuses.change', 'Change status ({{status}})', {
                  status: label
                })}
                aria-busy={saving}
                disabled={disabled}
              >
                <meta.icon className={cn('size-3.5', meta.tone)} />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {label}
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent className="w-44" align="start">
          <WorktreeStatusChoices
            disabled={disabled || saving}
            workspaceStatuses={workspaceStatuses}
            contextWorkspaceStatus={id}
            onAssignWorkspaceStatus={(next) => void assign(next)}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  )
}
