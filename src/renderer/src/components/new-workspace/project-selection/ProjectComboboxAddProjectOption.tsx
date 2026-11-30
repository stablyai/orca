import React from 'react'
import { ChevronRight, Plus, Settings } from 'lucide-react'
import type { AddRemoteHostMode } from '@/components/sidebar/host-admission/ssh/AddRemoteHostDialog'
import type { AddRepoDialogEntryRequest } from '@/components/sidebar/project-admission/dialog/add-repo-dialog-types'
import { ADD_PROJECT_MENU_ATTRIBUTE } from '@/components/sidebar/project-admission/menu/add-project-menu-dom'
import { AddProjectMenu } from '@/components/sidebar/project-admission/menu/AddProjectMenu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { COMBOBOX_MENU_ROW } from '../type-ahead/type-ahead-combobox-styles'

export type ProjectComboboxAddProjectMenu = {
  defaultHostId?: ExecutionHostId | null
  onOpenEntryRequest: (request: AddRepoDialogEntryRequest) => void
  onOpenRemoteHostDialog: (mode: AddRemoteHostMode) => void
}

export function focusCascadedAddProjectMenuFirstItem(): void {
  requestAnimationFrame(() => {
    document
      .querySelector<HTMLElement>(
        `[${ADD_PROJECT_MENU_ATTRIBUTE}] [role="menuitem"]:not([data-disabled])`
      )
      ?.focus()
  })
}

export function ProjectComboboxAddProjectOption({
  optionId,
  armed,
  manageOptionId,
  manageArmed = false,
  cascadeOpen,
  cascadeAutoFocus,
  addProjectMenu,
  onAddProject,
  onManageProjects,
  onArm,
  onArmManage,
  onCommitPlain,
  onCommitManage,
  onCascadeOpenChange,
  onCascadeAutoFocusChange,
  onCloseCombobox,
  onFocusSearchInput
}: {
  optionId?: string
  armed: boolean
  manageOptionId?: string
  manageArmed?: boolean
  cascadeOpen: boolean
  cascadeAutoFocus: boolean
  addProjectMenu?: ProjectComboboxAddProjectMenu
  onAddProject?: () => void
  onManageProjects?: () => void
  onArm: () => void
  onArmManage?: () => void
  onCommitPlain: () => void
  onCommitManage?: () => void
  onCascadeOpenChange: (open: boolean) => void
  onCascadeAutoFocusChange: (autoFocus: boolean) => void
  onCloseCombobox: () => void
  onFocusSearchInput: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const label = t('auto.components.new.workspace.ProjectCombobox.addProject', 'Add project')
  const manageLabel = t(
    'auto.components.new.workspace.ProjectCombobox.manageProjects',
    'Manage projects'
  )

  if (!addProjectMenu && !onAddProject && !onManageProjects) {
    return null
  }

  return (
    <div className="shrink-0 border-t border-border p-1">
      {addProjectMenu ? (
        <AddProjectMenu
          open={cascadeOpen}
          onOpenChange={onCascadeOpenChange}
          side="right"
          align="end"
          sideOffset={6}
          autoFocusFirstItem={cascadeAutoFocus}
          defaultHostId={addProjectMenu.defaultHostId}
          onOpenEntryRequest={addProjectMenu.onOpenEntryRequest}
          onBeforeLaunchAction={onCloseCombobox}
          onOpenRemoteHostDialog={addProjectMenu.onOpenRemoteHostDialog}
          onNavigateBack={() => {
            onCascadeOpenChange(false)
            onFocusSearchInput()
          }}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          <div
            role="option"
            id={optionId}
            aria-selected={armed}
            aria-haspopup="menu"
            data-armed={armed || undefined}
            onPointerDown={(event) => event.preventDefault()}
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={() => {
              onArm()
              onCascadeAutoFocusChange(false)
              onCascadeOpenChange(true)
            }}
            onMouseMove={() => {
              onArm()
              if (!cascadeOpen) {
                onCascadeAutoFocusChange(false)
                onCascadeOpenChange(true)
              }
            }}
            onClick={() => {
              onArm()
              onCascadeAutoFocusChange(true)
              if (cascadeOpen) {
                focusCascadedAddProjectMenuFirstItem()
              } else {
                onCascadeOpenChange(true)
              }
            }}
            className={cn(
              COMBOBOX_MENU_ROW,
              (armed || cascadeOpen) && 'bg-accent text-accent-foreground'
            )}
          >
            <span className="flex h-4 w-4 shrink-0 items-center justify-center">
              <Plus className="size-3.5 text-muted-foreground" />
            </span>
            <span className="truncate">{label}</span>
            <ChevronRight className="ml-auto size-3.5 shrink-0 text-muted-foreground" />
          </div>
        </AddProjectMenu>
      ) : onAddProject ? (
        <div
          role="option"
          id={optionId}
          aria-selected={armed}
          data-armed={armed || undefined}
          onMouseDown={(event) => event.preventDefault()}
          onMouseMove={onArm}
          onClick={onCommitPlain}
          className={cn(COMBOBOX_MENU_ROW, armed && 'bg-accent text-accent-foreground')}
        >
          <span className="flex h-4 w-4 shrink-0 items-center justify-center">
            <Plus className="size-3.5 text-muted-foreground" />
          </span>
          <span className="truncate">{label}</span>
        </div>
      ) : null}
      {onManageProjects ? (
        <div
          role="option"
          id={manageOptionId}
          aria-selected={manageArmed}
          data-armed={manageArmed || undefined}
          onMouseDown={(event) => event.preventDefault()}
          onMouseMove={onArmManage}
          onClick={onCommitManage}
          className={cn(COMBOBOX_MENU_ROW, manageArmed && 'bg-accent text-accent-foreground')}
        >
          <span className="flex h-4 w-4 shrink-0 items-center justify-center">
            <Settings className="size-3.5 text-muted-foreground" />
          </span>
          <span className="truncate">{manageLabel}</span>
        </div>
      ) : null}
    </div>
  )
}
