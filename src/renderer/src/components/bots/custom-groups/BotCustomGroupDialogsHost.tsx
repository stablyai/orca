import React from 'react'
import type { Bot } from '../../../../../shared/bot-types'
import type { CustomBotGroupsConfig } from '../../../../../shared/bots/custom-bot-groups'
import { BotDepartmentDialog } from './BotDepartmentDialog'
import { BotProjectDialog } from './BotProjectDialog'
import type { CustomGroupDialogState } from './use-sidebar-bot-custom-groups'

export function BotCustomGroupDialogsHost({
  dialogState,
  config,
  bots,
  onClose,
  onSaveDepartment,
  onSaveProject
}: {
  dialogState: CustomGroupDialogState
  config: CustomBotGroupsConfig
  bots: readonly Bot[]
  onClose: () => void
  onSaveDepartment: (next: CustomBotGroupsConfig, action: 'saved' | 'deleted') => Promise<void>
  onSaveProject: (next: CustomBotGroupsConfig, action: 'saved' | 'deleted') => Promise<void>
}): React.JSX.Element | null {
  if (!dialogState) {
    return null
  }
  if (dialogState.kind === 'department') {
    const department = dialogState.departmentId
      ? config.departments.find((item) => item.id === dialogState.departmentId)
      : undefined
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
  const project = dialogState.projectId
    ? config.projects.find((item) => item.id === dialogState.projectId)
    : undefined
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
