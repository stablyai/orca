import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import React from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, Plus, Settings, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { Switch } from '@/components/ui/switch'
import type { WorkspaceStatusDefinition } from '../../../../../../shared/worktree/types'
import { getWorkspaceStatusVisualMeta } from '../../workspace-status/presentation/workspace-status'
import WorkspaceStatusAppearancePopover from '../../workspace-status/presentation/WorkspaceStatusAppearancePopover'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isTaskIntegrationVisible } from '../../../../../../shared/work-items/task-providers'
import { translateWorkspaceBoardStatusLabel } from '../../workspace-status/presentation/workspace-board-status-label'

type WorkspaceKanbanSettingsMenuProps = {
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  hostManagedStatuses: readonly WorkspaceStatusDefinition[]
  syncTaskStatusFromWorkspaceBoard: boolean
  onSyncTaskStatusFromWorkspaceBoardChange: (enabled: boolean) => void
  onRenameStatus: (statusId: string, label: string) => void
  onChangeStatusColor: (statusId: string, color: string) => void
  onChangeStatusIcon: (statusId: string, icon: string) => void
  onMoveStatus: (statusId: string, direction: -1 | 1) => void
  onRemoveStatus: (statusId: string) => void
  onAddStatus: () => void
}

export default function WorkspaceKanbanSettingsMenu({
  workspaceStatuses,
  hostManagedStatuses,
  syncTaskStatusFromWorkspaceBoard,
  onSyncTaskStatusFromWorkspaceBoardChange,
  onRenameStatus,
  onChangeStatusColor,
  onChangeStatusIcon,
  onMoveStatus,
  onRemoveStatus,
  onAddStatus
}: WorkspaceKanbanSettingsMenuProps): React.JSX.Element {
  const t = useTranslate()
  const linearVisible = useAppStoreKey('settings', (settings) =>
    isTaskIntegrationVisible(settings, 'linear')
  )
  const { i18n } = useTranslation()
  const language = i18n.resolvedLanguage ?? i18n.language
  const hostManagedLabelId = React.useId()
  return (
    <DropdownMenu modal={false}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t(
                'auto.components.sidebar.WorkspaceKanbanSettingsMenu.26cbc92150',
                'Workspace board settings'
              )}
              data-contextual-tour-target="workspace-board-settings"
              className="text-muted-foreground"
            >
              <Settings className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {t('auto.components.sidebar.WorkspaceKanbanSettingsMenu.34f03eb0de', 'Board settings')}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="end"
        sideOffset={8}
        collisionPadding={8}
        className="max-h-[min(80vh,720px)] w-80 overflow-y-auto p-2 scrollbar-sleek"
        onInteractOutside={(event) => {
          const target = event.target
          if (
            target instanceof Element &&
            target.closest('[data-workspace-status-appearance-popover]')
          ) {
            event.preventDefault()
          }
        }}
      >
        {linearVisible ? (
          <div className="px-1 pb-2">
            <div className="flex items-start justify-between gap-3 rounded-md px-1.5 py-1.5 hover:bg-worktree-sidebar-accent/70">
              <span className="min-w-0 space-y-0.5">
                <span className="block text-[12px] font-medium leading-4 text-foreground">
                  {t(
                    'auto.components.sidebar.WorkspaceKanbanSettingsMenu.87d24a0c2f',
                    'Sync board and issue status'
                  )}
                </span>
                <span className="block text-[11px] leading-4 text-muted-foreground">
                  {t(
                    'auto.components.sidebar.WorkspaceKanbanSettingsMenu.4c2eaa78cc',
                    'Moving a linked workspace updates its Linear issue status when a matching workflow state exists.'
                  )}
                </span>
              </span>
              <Switch
                checked={syncTaskStatusFromWorkspaceBoard}
                onCheckedChange={() =>
                  onSyncTaskStatusFromWorkspaceBoardChange(!syncTaskStatusFromWorkspaceBoard)
                }
                aria-label={t(
                  'auto.components.sidebar.WorkspaceKanbanSettingsMenu.87d24a0c2f',
                  'Sync board and issue status'
                )}
              />
            </div>
          </div>
        ) : null}
        <DropdownMenuLabel>
          {t('auto.components.sidebar.WorkspaceKanbanSettingsMenu.395e541d5d', 'Statuses')}
        </DropdownMenuLabel>
        <div className="space-y-2 px-1 pb-1">
          {workspaceStatuses.map((status, index) => {
            const meta = getWorkspaceStatusVisualMeta(status, t)
            const displayLabel = translateWorkspaceBoardStatusLabel(status)
            return (
              <div
                key={status.id}
                className="rounded-md border border-border/70 bg-background/40 p-1.5"
              >
                <div className="flex items-center gap-1">
                  <meta.icon className={cn('size-3.5 shrink-0', meta.tone)} />
                  <ImeInput
                    key={`${status.id}:${language}`}
                    defaultValue={displayLabel}
                    onBlur={(event) =>
                      onRenameStatus(
                        status.id,
                        event.target.value === displayLabel ? status.label : event.target.value
                      )
                    }
                    onKeyDown={(event) => {
                      event.stopPropagation()
                      if (event.key === 'Enter') {
                        event.currentTarget.blur()
                      }
                    }}
                    className="h-7 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-[12px] text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    aria-label={t(
                      'auto.components.sidebar.WorkspaceKanbanSettingsMenu.8ce44af9a8',
                      'Rename {{value0}}',
                      { value0: displayLabel }
                    )}
                  />
                  <WorkspaceStatusAppearancePopover
                    status={status}
                    onChangeColor={onChangeStatusColor}
                    onChangeIcon={onChangeStatusIcon}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="size-7"
                    disabled={index === 0}
                    onClick={() => onMoveStatus(status.id, -1)}
                    aria-label={t(
                      'auto.components.sidebar.WorkspaceKanbanSettingsMenu.b45b350eb0',
                      'Move {{value0}} left',
                      { value0: displayLabel }
                    )}
                  >
                    <ArrowUp className="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="size-7"
                    disabled={index === workspaceStatuses.length - 1}
                    onClick={() => onMoveStatus(status.id, 1)}
                    aria-label={t(
                      'auto.components.sidebar.WorkspaceKanbanSettingsMenu.moveStatusRight',
                      'Move {{value0}} right',
                      { value0: displayLabel }
                    )}
                  >
                    <ArrowDown className="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="size-7 text-muted-foreground hover:text-destructive"
                    disabled={workspaceStatuses.length <= 1}
                    onClick={() => onRemoveStatus(status.id)}
                    aria-label={t(
                      'auto.components.sidebar.WorkspaceKanbanSettingsMenu.054cb50df7',
                      'Remove {{value0}}',
                      { value0: displayLabel }
                    )}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </div>
            )
          })}
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="mt-1 h-7 w-full justify-start text-[12px]"
            onClick={onAddStatus}
          >
            <Plus className="size-3.5" />
            {t('auto.components.sidebar.WorkspaceKanbanSettingsMenu.79eb990aa4', 'Add status')}
          </Button>
        </div>
        {hostManagedStatuses.length > 0 ? (
          <div
            role="group"
            aria-labelledby={hostManagedLabelId}
            className="mt-2 border-t border-border/70 pt-2"
          >
            <DropdownMenuLabel id={hostManagedLabelId}>
              {t(
                'auto.components.sidebar.WorkspaceKanbanSettingsMenu.hostManagedStatuses',
                'Host-managed statuses'
              )}
            </DropdownMenuLabel>
            <p className="px-2 text-[11px] leading-4 text-muted-foreground">
              {t(
                'auto.components.sidebar.WorkspaceKanbanSettingsMenu.hostManagedStatusesReadOnly',
                'Read-only here. Edit these statuses on their paired hosts.'
              )}
            </p>
            <ul className="mt-1 space-y-0.5 px-2">
              {hostManagedStatuses.map((status) => {
                const meta = getWorkspaceStatusVisualMeta(status, t)
                return (
                  <li key={status.id} className="flex items-center gap-1.5 px-1 py-0.5 text-[12px]">
                    <meta.icon aria-hidden="true" className={cn('size-3.5 shrink-0', meta.tone)} />
                    <span className="min-w-0 break-words">
                      {translateWorkspaceBoardStatusLabel(status)}
                    </span>
                  </li>
                )
              })}
            </ul>
          </div>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
