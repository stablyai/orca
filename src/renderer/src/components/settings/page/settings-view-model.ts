import { cancelSettingsListReveal } from '../section-layout/settings-list-scroll'
import { useCallback } from 'react'
import type { SettingsNavGroup } from '@/components/settings/navigation/settings-navigation-types'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { SettingsStoreModel } from './use-settings-store-model'
import type { SettingsInteractionController } from './use-settings-interaction-controller'
import type { SettingsNavigationModel } from '../navigation/use-settings-navigation-model'
import {
  cancelPendingSettingsDeepLinkTargetWatch,
  getSettingsNavGroupDefinitionsForSearch
} from '../navigation/settings-navigation-foundations'
import { cancelPendingSettingsTargetFocus } from '../navigation/settings-target-focus'
import type { SettingsSearchResult } from '../navigation/settings-search-results'
import { useSettingsProjectSelectionContinuity } from './use-settings-project-selection-continuity'
import {
  getSettingsEntryHostSelection,
  getSettingsProjectSelectedSetup,
  type SettingsProjectHostSelection
} from '../navigation/settings-project-list'

/**
 * Authority for a compact-drawer action. The prompt is asked without side effects, the action is
 * re-checked, and only then are the discard, the drawer close and the navigation applied together.
 */
export type SettingsActionAuthority = {
  isCurrent: () => boolean
  onAccepted: () => void
  onTokenRetired: (listener: () => void) => () => void
}

/** Asks without side effects; retiring the action closes the prompt as Cancel, so a stale Discard can't clear drafts. */
async function askUntilRetired(
  authority: SettingsActionAuthority,
  ask: (signal?: AbortSignal) => Promise<boolean>
): Promise<boolean> {
  const controller = new AbortController()
  const stopWatching = authority.onTokenRetired(() => controller.abort())
  try {
    return await ask(controller.signal)
  } finally {
    stopWatching()
  }
}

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
    setSettingsProjectHostSelection,
    setPendingNavRequestTick,
    setSettingsSearchQuery,
    settingsSearchQuery,
    releaseNativeAccounts
  } = model
  const {
    applySourceControlAiPromptDiscard,
    captureSettingsVisit,
    claimDestinationGeneration,
    confirmDiscardSourceControlAiPromptChanges,
    hasUnsavedSourceControlAiPromptChangesRef,
    pendingGenRef,
    promptDiscardSourceControlAiPromptChanges,
    contentScrollRef,
    pendingNavSectionRef,
    pendingScrollTargetRef,
    pendingScrollTargetWatchRef,
    pendingFocusTargetRef,
    pendingFocusWatchRef
  } = interactions
  useSettingsProjectSelectionContinuity(model)
  // Wide callers keep today's ask-and-discard; a compact caller asks first and applies only while current.
  // Either way an answer that lands after this Settings visit ended navigates nowhere.
  const acceptNavigation = useCallback(
    async (crossesSection: boolean, authority?: SettingsActionAuthority): Promise<boolean> => {
      const isVisitCurrent = captureSettingsVisit()
      if (!authority) {
        if (crossesSection && !(await confirmDiscardSourceControlAiPromptChanges())) {
          return false
        }
        return isVisitCurrent()
      }
      const needsAsk = crossesSection && hasUnsavedSourceControlAiPromptChangesRef.current
      if (needsAsk) {
        const confirmed = await askUntilRetired(
          authority,
          promptDiscardSourceControlAiPromptChanges
        )
        if (!confirmed) {
          return false
        }
      }
      if (!authority.isCurrent() || !isVisitCurrent()) {
        return false
      }
      if (needsAsk) {
        applySourceControlAiPromptDiscard()
      }
      authority.onAccepted()
      return true
    },
    [
      applySourceControlAiPromptDiscard,
      captureSettingsVisit,
      confirmDiscardSourceControlAiPromptChanges,
      hasUnsavedSourceControlAiPromptChangesRef,
      promptDiscardSourceControlAiPromptChanges
    ]
  )

  const scrollToSection = useCallback(
    async (
      sectionId: string,
      checkout?: SettingsProjectHostSelection,
      authority?: SettingsActionAuthority
    ): Promise<boolean> => {
      if (!(await acceptNavigation(sectionId !== activeSectionId, authority))) {
        return false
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
      // A pane pick retires whichever navigation owned the pending refs.
      claimDestinationGeneration()
      pendingGenRef.current = null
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
      return true
    },
    [
      acceptNavigation,
      claimDestinationGeneration,
      pendingGenRef,
      activeSectionId,
      releaseNativeAccounts,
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
    async (result: SettingsSearchResult, authority?: SettingsActionAuthority): Promise<boolean> => {
      const sectionId = result.section.id
      const crossesSection = sectionId !== activeSectionId
      if (!(await acceptNavigation(crossesSection, authority))) {
        return false
      }
      if (crossesSection) {
        releaseNativeAccounts()
      }
      cancelSettingsListReveal()
      setHighlightedSettingsTarget(null)
      cancelPendingSettingsTargetFocus({ pendingFocusTargetRef, pendingFocusWatchRef })
      claimDestinationGeneration()
      pendingNavSectionRef.current = sectionId
      pendingScrollTargetRef.current = result.targetId
      // Pending refs cannot schedule the jump effect; trigger a render.
      setPendingNavRequestTick((tick) => tick + 1)
      return true
    },
    [
      acceptNavigation,
      claimDestinationGeneration,
      activeSectionId,
      pendingNavSectionRef,
      pendingScrollTargetRef,
      pendingFocusTargetRef,
      pendingFocusWatchRef,
      releaseNativeAccounts,
      setHighlightedSettingsTarget,
      setPendingNavRequestTick
    ]
  )

  const openComputerUseFromBrowser = useCallback(async () => {
    const isVisitCurrent = captureSettingsVisit()
    if (!(await confirmDiscardSourceControlAiPromptChanges()) || !isVisitCurrent()) {
      return
    }
    cancelPendingSettingsTargetFocus({ pendingFocusTargetRef, pendingFocusWatchRef })
    claimDestinationGeneration()
    pendingNavSectionRef.current = 'computer-use'
    pendingScrollTargetRef.current = 'computer-use'
    if (settingsSearchQuery !== '') {
      setSettingsSearchQuery('')
      return
    }
    // Pending refs cannot schedule the jump effect; trigger a render.
    setPendingNavRequestTick((tick) => tick + 1)
  }, [
    captureSettingsVisit,
    claimDestinationGeneration,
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
    'projectNavSections' | 'projectTree' | 'visibleNavSections' | 'neededSectionIds'
  >,
  t: Translate = translate
) {
  const generalNavSections = navigation.visibleNavSections.filter(
    (section) => section.group !== 'repositories'
  )
  const generalNavGroupDefinitions = getSettingsNavGroupDefinitionsForSearch(
    navigation.visibleNavSections,
    model.settingsSearchQuery
  )
  const generalNavGroups: SettingsNavGroup[] = generalNavGroupDefinitions
    .map((group) => ({
      id: group.id,
      title: t(group.titleKey, group.titleDefault),
      sections: generalNavSections.filter((section) => section.group === group.id)
    }))
    .filter((group) => group.sections.length > 0 || group.id === 'setup')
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
    generalNavGroups,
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
