import type { SettingsRenderContext } from './settings-render-context'
import { PROJECT_SETTINGS_SECTION_ID } from '../navigation/settings-navigation-types'
import { isBotsSettingsSection } from '../bots/bot-settings-section-ids'
import { getSettingsCheckoutHostId } from '../navigation/settings-checkout-list'
import { getSettingsGroupSectionId } from '../navigation/settings-project-tree'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { projectGroupHookOwner } from '../../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import {
  SettingsHostScopePicker,
  shouldShowSettingsHostScopePicker
} from '../host-scope/SettingsHostScopePicker'
import {
  SettingsProjectHostPicker,
  SettingsSingleHostBadge
} from '../host-scope/SettingsProjectHostPicker'

export function renderSettingsHeaderHostPicker(context: SettingsRenderContext): React.ReactNode {
  const { model, view } = context
  if (
    isBotsSettingsSection(model.activeSectionId) ||
    model.activeSectionId === PROJECT_SETTINGS_SECTION_ID
  ) {
    return null
  }
  const showMultiHostContext =
    !model.isWebClient &&
    shouldShowSettingsHostScopePicker(model.settingsHostScope, model.runtimeEnvironments)

  if (view.activeProject && view.activeCheckout) {
    const activeProject = view.activeProject
    if (activeProject.setups.length > 1) {
      return (
        <SettingsProjectHostPicker
          project={activeProject}
          activeCheckout={view.activeCheckout}
          onSelect={(setup) => {
            model.setSettingsProjectHostSelection(
              activeProject.selectionKey,
              setup.hostId,
              setup.id
            )
            if (model.isWebClient) {
              return
            }
            const parsed = parseExecutionHostId(setup.hostId)
            if (parsed?.kind === 'local') {
              model.setSettingsHostChoice({ kind: 'local' })
            } else if (
              parsed?.kind === 'runtime' &&
              model.runtimeEnvironments.some((env) => env.id === parsed.environmentId)
            ) {
              model.setSettingsHostChoice({
                kind: 'environment',
                environmentId: parsed.environmentId
              })
            }
          }}
        />
      )
    }
    return showMultiHostContext ||
      getSettingsCheckoutHostId(view.activeCheckout) !== LOCAL_EXECUTION_HOST_ID ? (
      <SettingsSingleHostBadge setup={view.activeCheckout} />
    ) : null
  }

  if (model.activeSectionId.startsWith('group-')) {
    const activeGroup = model.hookSettingsGroups.find((group) => {
      const owner = projectGroupHookOwner(group)
      return owner !== null && getSettingsGroupSectionId(owner.id) === model.activeSectionId
    })
    if (!activeGroup) {
      return null
    }
    const groupHostId = getRepoExecutionHostId(activeGroup)
    return showMultiHostContext || groupHostId !== LOCAL_EXECUTION_HOST_ID ? (
      <SettingsSingleHostBadge hostId={groupHostId} path={activeGroup.parentPath ?? undefined} />
    ) : null
  }

  return showMultiHostContext ? (
    <SettingsHostScopePicker
      scope={model.settingsHostScope}
      environments={model.runtimeEnvironments}
      onChoose={model.setSettingsHostChoice}
    />
  ) : null
}
