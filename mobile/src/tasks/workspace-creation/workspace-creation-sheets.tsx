import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { MobileColorScheme } from '../../theme/mobile-theme'
import type { WorkspaceCreation } from './use-workspace-creation'
import { renderMobileTasksWorkspaceCreateTargetPicker } from './mobile-tasks-create-drawers'
import {
  renderMobileTasksWorkspaceAgentPicker,
  renderMobileTasksWorkspaceCreateDrawer,
  renderMobileTasksWorkspaceCreateRepoPicker
} from './mobile-tasks-workspace-create-drawer'
import {
  renderMobileTasksWorkspaceBaseBranchPicker,
  renderMobileTasksWorkspaceSparsePicker
} from './mobile-tasks-workspace-option-pickers'
import {
  renderMobileTasksOrcaYamlTrustDrawer,
  renderMobileTasksSetupTrustDrawer,
  renderMobileTasksWorkspaceSparseDrawer
} from './mobile-tasks-workspace-trust-drawers'

type SheetsScreen = Pick<
  ConnectionPresentationModel,
  | 'client'
  | 'colors'
  | 'composerInputStyles'
  | 'groupFieldStyles'
  | 'persistSetupHookTrust'
  | 'setError'
  | 'styles'
  | 't'
  | 'workspaceRepos'
>

export type WorkspaceCreationSheetsModel = SheetsScreen & WorkspaceCreation & { shown: boolean }

export function WorkspaceCreationSheets({
  shown,
  screen,
  workspaceCreation,
  colorScheme
}: {
  shown: boolean
  screen: SheetsScreen
  workspaceCreation: WorkspaceCreation
  colorScheme: MobileColorScheme
}) {
  const model = { ...screen, ...workspaceCreation, shown }
  return (
    <>
      {renderMobileTasksWorkspaceCreateTargetPicker(model)}

      {renderMobileTasksWorkspaceCreateDrawer(model, colorScheme)}

      {renderMobileTasksWorkspaceCreateRepoPicker(model)}

      {renderMobileTasksWorkspaceAgentPicker(model)}

      {renderMobileTasksWorkspaceBaseBranchPicker(model)}

      {renderMobileTasksWorkspaceSparsePicker(model)}

      {renderMobileTasksWorkspaceSparseDrawer(model)}

      {renderMobileTasksSetupTrustDrawer(model)}

      {renderMobileTasksOrcaYamlTrustDrawer(model)}
    </>
  )
}
