import { useCallback } from 'react'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { SettingsStoreModel } from './use-settings-store-model'
import type { SettingsInteractionController } from './use-settings-interaction-controller'
import type { ProjectSettingsSubpage } from '../repository/project/ProjectSettingsHub'
import {
  getSettingsEntryHostSelection,
  getSettingsProjectSelectedSetup,
  type SettingsProject
} from '../navigation/settings-project-list'

type ProjectDiscardModel = Pick<
  SettingsStoreModel,
  | 'activeSectionId'
  | 'settingsProjectList'
  | 'settingsProjectHostSelection'
  | 'settingsProjectSetupSelection'
  | 'settingsHostScope'
  | 'setProjectSubPage'
  | 'setSettingsProjectHostSelection'
  | 'isWebClient'
  | 'runtimeEnvironments'
  | 'setSettingsHostChoice'
>

type CheckoutIdentity = Pick<ProjectHostSetup, 'id' | 'hostId'>

/** Resolve the currently effective checkout the same way the repository pane does. */
export function isSelectedProjectCheckout(
  project: SettingsProject,
  checkout: CheckoutIdentity,
  hostSelection: SettingsStoreModel['settingsProjectHostSelection'],
  setupSelection: SettingsStoreModel['settingsProjectSetupSelection'],
  hostScope: SettingsStoreModel['settingsHostScope']
): boolean {
  const selection = getSettingsEntryHostSelection(project, hostSelection, setupSelection)
  const current = getSettingsProjectSelectedSetup(
    project.setups,
    selection?.hostId,
    selection?.setupId,
    getRuntimeTargetHostId(hostScope.target)
  )
  return current !== undefined && current.id === checkout.id && current.hostId === checkout.hostId
}

/** Project subpage and checkout changes that unmount the repository pane share the Settings discard check. */
export function useSettingsProjectDiscardActions(
  model: ProjectDiscardModel,
  confirmDiscard: SettingsInteractionController['confirmDiscardSourceControlAiPromptChanges']
) {
  const {
    activeSectionId,
    settingsProjectList,
    settingsProjectHostSelection,
    settingsProjectSetupSelection,
    settingsHostScope,
    setProjectSubPage,
    setSettingsProjectHostSelection,
    isWebClient,
    runtimeEnvironments,
    setSettingsHostChoice
  } = model

  const changeProjectSubPage = useCallback(
    async (page: ProjectSettingsSubpage | null): Promise<void> => {
      if (!(await confirmDiscard())) {
        return
      }
      setProjectSubPage(page)
    },
    [confirmDiscard, setProjectSubPage]
  )

  const selectProjectHeaderHost = useCallback(
    async (setup: ProjectHostSetup): Promise<void> => {
      const activeProject = settingsProjectList.find(
        (entry) => `repo-${entry.representativeRepoId}` === activeSectionId
      )
      if (!activeProject) {
        return
      }
      const isActiveCheckout = isSelectedProjectCheckout(
        activeProject,
        setup,
        settingsProjectHostSelection,
        settingsProjectSetupSelection,
        settingsHostScope
      )
      if (!isActiveCheckout && !(await confirmDiscard())) {
        return
      }
      setSettingsProjectHostSelection(activeProject.selectionKey, setup.hostId, setup.id)
      if (isWebClient) {
        return
      }
      const parsed = parseExecutionHostId(setup.hostId)
      if (parsed?.kind === 'local') {
        setSettingsHostChoice({ kind: 'local' })
      } else if (
        parsed?.kind === 'runtime' &&
        runtimeEnvironments.some((env) => env.id === parsed.environmentId)
      ) {
        setSettingsHostChoice({
          kind: 'environment',
          environmentId: parsed.environmentId
        })
      }
    },
    [
      activeSectionId,
      settingsProjectList,
      settingsProjectHostSelection,
      settingsProjectSetupSelection,
      settingsHostScope,
      confirmDiscard,
      setSettingsProjectHostSelection,
      isWebClient,
      runtimeEnvironments,
      setSettingsHostChoice
    ]
  )

  return { changeProjectSubPage, selectProjectHeaderHost }
}
