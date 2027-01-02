import { cancelSettingsListReveal } from '../section-layout/settings-list-scroll'
import { useCallback, useEffect, useRef } from 'react'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { SettingsStoreModel } from './use-settings-store-model'
import type { SettingsInteractionController } from './use-settings-interaction-controller'
import type { SettingsNavigationModel } from '../navigation/use-settings-navigation-model'
import { cancelPendingSettingsDeepLinkTargetWatch } from '../navigation/settings-navigation-foundations'
import { findSettingsPageRow } from '../navigation/settings-pages'
import { cancelPendingSettingsTargetFocus } from '../navigation/settings-target-focus'
import type { SettingsSearchResult } from '../navigation/settings-search-results'
import { LOCAL_SETTINGS_HOST_SCOPE } from '@/runtime/hosts/selection/settings-host-scope'
import {
  chatRowNeedsThisComputer,
  pickedHostRows
} from '../host-scope/use-settings-host-navigation'
import {
  getSettingsEntryHostSelection,
  getSettingsProjectSelectedSetup,
  type SettingsProjectHostSelection
} from '../navigation/settings-project-list'

export function useSettingsNavigationActions(
  model: Pick<
    SettingsStoreModel,
    | 'setHighlightedSettingsTarget'
    | 'generalSubPage'
    | 'setGeneralSubPage'
    | 'setMcpServerSubPage'
    | 'setProjectSubPage'
    | 'activeSectionId'
    | 'setActiveSectionId'
    | 'settingsProjectList'
    | 'settingsNavigationTarget'
    | 'setSettingsProjectHostSelection'
    | 'setPendingNavRequestTick'
    | 'setSettingsSearchQuery'
    | 'settingsSearchQuery'
    | 'releaseNativeAccounts'
    | 'runtimeEnvironments'
    | 'settingsHostScope'
    | 'setSettingsHostChoice'
  >,
  interactions: SettingsInteractionController
) {
  const {
    activeSectionId,
    setHighlightedSettingsTarget,
    setGeneralSubPage,
    setMcpServerSubPage,
    setProjectSubPage,
    setActiveSectionId,
    settingsNavigationTarget,
    settingsProjectList,
    setSettingsProjectHostSelection,
    setPendingNavRequestTick,
    setSettingsSearchQuery,
    settingsSearchQuery,
    releaseNativeAccounts,
    runtimeEnvironments,
    settingsHostScope,
    setSettingsHostChoice
  } = model
  const {
    confirmDiscardSourceControlAiPromptChanges,
    contentScrollRef,
    pendingNavSectionRef,
    pendingScrollTargetRef,
    pendingScrollTargetWatchRef,
    pendingFocusTargetRef,
    pendingFocusWatchRef
  } = interactions

  const activeProjectRef = useRef<{ sectionId: string; selectionKey: string } | null>(null)
  useEffect(() => {
    const project = settingsProjectList.find(
      (entry) => `repo-${entry.representativeRepoId}` === activeSectionId
    )
    if (project) {
      activeProjectRef.current = { sectionId: activeSectionId, selectionKey: project.selectionKey }
      return
    }
    // If the representative was removed, keep the page on its surviving checkouts.
    const previous = activeProjectRef.current
    if (previous?.sectionId === activeSectionId && !settingsNavigationTarget) {
      const surviving = settingsProjectList.find(
        (entry) => entry.selectionKey === previous.selectionKey
      )
      if (surviving) {
        setActiveSectionId(`repo-${surviving.representativeRepoId}`)
      }
    }
  }, [activeSectionId, setActiveSectionId, settingsNavigationTarget, settingsProjectList])

  const scrollToSection = useCallback(
    async (sectionId: string, checkout?: SettingsProjectHostSelection): Promise<void> => {
      if (sectionId !== activeSectionId && !(await confirmDiscardSourceControlAiPromptChanges())) {
        return
      }
      cancelSettingsListReveal()
      const container = contentScrollRef.current
      if (container) {
        container.scrollTo({ top: 0 })
      }
      if (settingsSearchQuery.trim() !== '') {
        // Clear stale filtering when selecting a result’s pane.
        setSettingsSearchQuery('')
      }
      // A plain pane pick supersedes any search or deep-link jump still waiting for its row.
      pendingNavSectionRef.current = null
      pendingScrollTargetRef.current = null
      cancelPendingSettingsDeepLinkTargetWatch(pendingScrollTargetWatchRef)
      cancelPendingSettingsTargetFocus({ pendingFocusTargetRef, pendingFocusWatchRef })
      setHighlightedSettingsTarget(null)
      setGeneralSubPage(null)
      setMcpServerSubPage(null)
      if (!(checkout && sectionId === activeSectionId)) {
        setProjectSubPage(null)
      }
      releaseNativeAccounts()
      if (checkout) {
        setSettingsProjectHostSelection(checkout.selectionKey, checkout.hostId, checkout.setupId)
      }
      setActiveSectionId(sectionId)
    },
    [
      activeSectionId,
      releaseNativeAccounts,
      confirmDiscardSourceControlAiPromptChanges,
      contentScrollRef,
      pendingNavSectionRef,
      pendingScrollTargetRef,
      pendingScrollTargetWatchRef,
      pendingFocusTargetRef,
      pendingFocusWatchRef,
      setActiveSectionId,
      setSettingsProjectHostSelection,
      setGeneralSubPage,
      setMcpServerSubPage,
      setProjectSubPage,
      setHighlightedSettingsTarget,
      setSettingsSearchQuery,
      settingsSearchQuery
    ]
  )

  const openSettingsSearchResult = useCallback(
    async (result: SettingsSearchResult): Promise<void> => {
      const sectionId = result.section.id
      if (sectionId !== activeSectionId) {
        if (!(await confirmDiscardSourceControlAiPromptChanges())) {
          return
        }
        releaseNativeAccounts()
      }
      const rows = pickedHostRows(settingsHostScope.target, runtimeEnvironments)
      if (chatRowNeedsThisComputer(sectionId, result.isPane ? undefined : result.entry, rows)) {
        setSettingsHostChoice(LOCAL_SETTINGS_HOST_SCOPE.target)
      }
      setProjectSubPage(result.entry.projectSubPage ?? null)
      setMcpServerSubPage(null)
      cancelSettingsListReveal()
      setHighlightedSettingsTarget(null)
      cancelPendingSettingsTargetFocus({ pendingFocusTargetRef, pendingFocusWatchRef })
      pendingNavSectionRef.current = sectionId
      pendingScrollTargetRef.current = result.targetId
      // Pending refs cannot schedule the jump effect; trigger a render.
      setPendingNavRequestTick((tick) => tick + 1)
    },
    [
      activeSectionId,
      confirmDiscardSourceControlAiPromptChanges,
      pendingNavSectionRef,
      pendingScrollTargetRef,
      pendingFocusTargetRef,
      pendingFocusWatchRef,
      releaseNativeAccounts,
      runtimeEnvironments,
      setHighlightedSettingsTarget,
      setProjectSubPage,
      setMcpServerSubPage,
      setPendingNavRequestTick,
      setSettingsHostChoice,
      settingsHostScope.target
    ]
  )

  const openComputerUseFromBrowser = useCallback(async () => {
    if (!(await confirmDiscardSourceControlAiPromptChanges())) {
      return
    }
    cancelPendingSettingsTargetFocus({ pendingFocusTargetRef, pendingFocusWatchRef })
    pendingNavSectionRef.current = 'computer-use'
    pendingScrollTargetRef.current = 'computer-use'
    if (settingsSearchQuery !== '') {
      setSettingsSearchQuery('')
      return
    }
    // Pending refs cannot schedule the jump effect; trigger a render.
    setPendingNavRequestTick((tick) => tick + 1)
  }, [
    confirmDiscardSourceControlAiPromptChanges,
    pendingNavSectionRef,
    pendingScrollTargetRef,
    pendingFocusTargetRef,
    pendingFocusWatchRef,
    setPendingNavRequestTick,
    setSettingsSearchQuery,
    settingsSearchQuery
  ])

  return { scrollToSection, openSettingsSearchResult, openComputerUseFromBrowser }
}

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
  const isFocusedShortcutsPane = model.activeSectionId === 'shortcuts'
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
