import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useSettingsNavigationActions } from './use-settings-navigation-actions'
import type { SettingsStoreModel } from './use-settings-store-model'
import type { SettingsNavigationModel } from '../navigation/use-settings-navigation-model'
import { findSettingsPageRow } from '../navigation/settings-pages'
import {
  getSettingsEntryHostSelection,
  getSettingsProjectSelectedSetup
} from '../navigation/settings-project-list'

export { useSettingsNavigationActions }
export type SettingsNavigationActions = ReturnType<typeof useSettingsNavigationActions>

export function buildSettingsViewModel(
  model: Pick<
    SettingsStoreModel,
    | 'settingsSearchQuery'
    | 'activeSectionId'
    | 'settingsProjectList'
    | 'settingsProjectHostSelection'
    | 'settingsProjectSetupSelection'
    | 'settingsHostScope'
  >,
  navigation: Pick<
    SettingsNavigationModel,
    | 'pageRows'
    | 'pageNavGroups'
    | 'projectNavSections'
    | 'projectTree'
    | 'visibleNavSections'
    | 'neededSectionIds'
  >
) {
  const { pageRows, pageNavGroups } = navigation
  const activePageRow = findSettingsPageRow(pageRows, model.activeSectionId)
  const activeProject = model.settingsProjectList.find(
    (project) => `repo-${project.representativeRepoId}` === model.activeSectionId
  )
  const selection = activeProject
    ? getSettingsEntryHostSelection(
        activeProject,
        model.settingsProjectHostSelection,
        model.settingsProjectSetupSelection
      )
    : undefined
  const fallbackHostId = getRuntimeTargetHostId(model.settingsHostScope.target)
  const activeCheckout = activeProject
    ? getSettingsProjectSelectedSetup(
        activeProject.setups,
        selection?.hostId,
        selection?.setupId,
        fallbackHostId
      )
    : undefined
  const isSectionMounted = (sectionId: string): boolean =>
    navigation.neededSectionIds.has(sectionId)
  const isFocusedShortcutsPane =
    model.activeSectionId === 'shortcuts' && model.settingsSearchQuery.trim() === ''
  const isFocusedSetupGuidePane =
    model.activeSectionId === 'setup-guide' && model.settingsSearchQuery.trim() === ''
  // Why no query check: search still shows only the active section.
  const isWidePluginsPane = model.activeSectionId === 'plugins'

  return {
    pageRows,
    pageNavGroups,
    activePageRow,
    repoNavSections: navigation.projectNavSections,
    projectTree: navigation.projectTree,
    activeProject,
    activeCheckout,
    isSectionMounted,
    isFocusedShortcutsPane,
    isFocusedSetupGuidePane,
    isWidePluginsPane
  }
}

export type SettingsViewModel = ReturnType<typeof buildSettingsViewModel>
