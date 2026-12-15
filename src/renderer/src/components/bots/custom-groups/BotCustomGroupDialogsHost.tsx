import React, { useEffect } from 'react'
import type { Bot } from '../../../../../shared/bot-types'
import type { CustomBotGroupsConfig } from '../../../../../shared/bots/custom-bot-groups'
import { BotDepartmentDialog } from './BotDepartmentDialog'
import { BotProjectDialog } from './BotProjectDialog'
import type { CustomGroupDialogState } from './use-sidebar-bot-custom-groups'

export function BotCustomGroupDialogsHost({
  customGroups,
  bots
}: {
  customGroups: {
    dialogState: CustomGroupDialogState
    config: CustomBotGroupsConfig
    closeDialog: () => void
    handleSaveDepartment: (
      next: CustomBotGroupsConfig,
      action: 'saved' | 'deleted'
    ) => Promise<void>
    handleSaveProject: (next: CustomBotGroupsConfig, action: 'saved' | 'deleted') => Promise<void>
  }
  bots: readonly Bot[]
}): React.JSX.Element | null {
  const {
    dialogState,
    config,
    closeDialog: onClose,
    handleSaveDepartment: onSaveDepartment,
    handleSaveProject: onSaveProject
  } = customGroups
  const department =
    dialogState?.kind === 'department' && dialogState.departmentId
      ? config.departments.find((item) => item.id === dialogState.departmentId)
      : undefined
  const project =
    dialogState?.kind === 'project' && dialogState.projectId
      ? config.projects.find((item) => item.id === dialogState.projectId)
      : undefined

  const missingEditTarget =
    (dialogState?.kind === 'department' &&
      Boolean(dialogState.departmentId) &&
      department === undefined) ||
    (dialogState?.kind === 'project' && Boolean(dialogState.projectId) && project === undefined)

  useEffect(() => {
    if (missingEditTarget) {
      onClose()
    }
  }, [missingEditTarget, onClose])

  if (!dialogState || missingEditTarget) {
    return null
  }
  if (dialogState.kind === 'department') {
    return (
      <BotDepartmentDialog
        open={true}
        department={department}
        config={config}
        bots={bots}
        onClose={onClose}
        onSave={onSaveDepartment}
      />
    )
  }
  return (
    <BotProjectDialog
      open={true}
      project={project}
      config={config}
      bots={bots}
      onClose={onClose}
      onSave={onSaveProject}
    />
  )
}
