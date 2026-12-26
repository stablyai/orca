import { cancelSettingsListReveal } from '../section-layout/settings-list-scroll'
import { useCallback, useEffect, useRef } from 'react'
import type { SettingsStoreModel } from './use-settings-store-model'
import type { SettingsInteractionController } from './use-settings-interaction-controller'
import { cancelPendingSettingsDeepLinkTargetWatch } from '../navigation/settings-navigation-foundations'
import { cancelPendingSettingsTargetFocus } from '../navigation/settings-target-focus'
import type { SettingsSearchResult } from '../navigation/settings-search-results'
import type { ProjectSettingsSubpage } from '../repository/project/ProjectSettingsHub'
import type { SettingsProjectHostSelection } from '../navigation/settings-project-list'
import {
  isSelectedProjectCheckout,
  useSettingsProjectDiscardActions
} from './use-settings-project-discard-actions'

export type SettingsNavigationModel = Pick<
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
  | 'projectSubPage'
  | 'settingsProjectHostSelection'
  | 'settingsProjectSetupSelection'
  | 'settingsHostScope'
  | 'isWebClient'
  | 'runtimeEnvironments'
  | 'setSettingsHostChoice'
>

type NavigationInteractions = Pick<
  SettingsInteractionController,
  | 'confirmDiscardSourceControlAiPromptChanges'
  | 'contentScrollRef'
  | 'pendingNavSectionRef'
  | 'pendingScrollTargetRef'
  | 'pendingScrollTargetWatchRef'
  | 'pendingFocusTargetRef'
  | 'pendingFocusWatchRef'
>

function useSettingsSectionNavigation(
  model: SettingsNavigationModel,
  interactions: NavigationInteractions,
  changeProjectSubPage: (page: ProjectSettingsSubpage | null) => Promise<void>
) {
  const {
    activeSectionId,
    setActiveSectionId,
    settingsProjectList,
    settingsNavigationTarget,
    settingsProjectHostSelection,
    settingsProjectSetupSelection,
    settingsHostScope,
    setSettingsProjectHostSelection,
    setHighlightedSettingsTarget,
    setGeneralSubPage,
    setMcpServerSubPage,
    setProjectSubPage,
    setSettingsSearchQuery,
    settingsSearchQuery,
    releaseNativeAccounts,
    projectSubPage,
    setPendingNavRequestTick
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
      const activeProject =
        sectionId === activeSectionId && checkout !== undefined
          ? settingsProjectList.find((entry) => `repo-${entry.representativeRepoId}` === sectionId)
          : undefined
      // Same-section picks still close a subpage or switch checkout, both of which drop drafts.
      const changesDraftScope =
        sectionId !== activeSectionId ||
        (checkout === undefined
          ? projectSubPage !== null
          : !activeProject ||
            !isSelectedProjectCheckout(
              activeProject,
              { id: checkout.setupId, hostId: checkout.hostId },
              settingsProjectHostSelection,
              settingsProjectSetupSelection,
              settingsHostScope
            ))
      if (changesDraftScope && !(await confirmDiscardSourceControlAiPromptChanges())) {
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
      settingsProjectList,
      projectSubPage,
      settingsProjectHostSelection,
      settingsProjectSetupSelection,
      settingsHostScope,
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
      const nextProjectSubPage = result.entry.projectSubPage ?? null
      const sectionChanges = sectionId !== activeSectionId
      // A same-section search hit on another subpage unmounts the current repository pane.
      if (
        (sectionChanges || nextProjectSubPage !== projectSubPage) &&
        !(await confirmDiscardSourceControlAiPromptChanges())
      ) {
        return
      }
      if (sectionChanges) {
        releaseNativeAccounts()
      }
      setProjectSubPage(nextProjectSubPage)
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
      projectSubPage,
      confirmDiscardSourceControlAiPromptChanges,
      pendingNavSectionRef,
      pendingScrollTargetRef,
      pendingFocusTargetRef,
      pendingFocusWatchRef,
      releaseNativeAccounts,
      setHighlightedSettingsTarget,
      setProjectSubPage,
      setMcpServerSubPage,
      setPendingNavRequestTick
    ]
  )

  const navigateToParent = useCallback(async (): Promise<void> => {
    if (activeSectionId === 'mcp-servers') {
      setMcpServerSubPage(null)
    } else if (activeSectionId.startsWith('repo-')) {
      await changeProjectSubPage(null)
    } else {
      await scrollToSection('general')
    }
  }, [activeSectionId, changeProjectSubPage, scrollToSection, setMcpServerSubPage])

  return { scrollToSection, openSettingsSearchResult, navigateToParent }
}

function useSettingsComputerUseNavigation(
  model: SettingsNavigationModel,
  interactions: NavigationInteractions
) {
  const { settingsSearchQuery, setSettingsSearchQuery, setPendingNavRequestTick } = model
  const {
    confirmDiscardSourceControlAiPromptChanges,
    pendingNavSectionRef,
    pendingScrollTargetRef,
    pendingFocusTargetRef,
    pendingFocusWatchRef
  } = interactions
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
  return { openComputerUseFromBrowser }
}

export function useSettingsNavigationActions(
  model: SettingsNavigationModel,
  interactions: NavigationInteractions
) {
  const { changeProjectSubPage, selectProjectHeaderHost } = useSettingsProjectDiscardActions(
    model,
    interactions.confirmDiscardSourceControlAiPromptChanges
  )
  const { scrollToSection, openSettingsSearchResult, navigateToParent } =
    useSettingsSectionNavigation(model, interactions, changeProjectSubPage)
  const { openComputerUseFromBrowser } = useSettingsComputerUseNavigation(model, interactions)
  return {
    scrollToSection,
    openSettingsSearchResult,
    openComputerUseFromBrowser,
    changeProjectSubPage,
    selectProjectHeaderHost,
    navigateToParent
  }
}
