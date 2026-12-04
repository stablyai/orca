import { cancelSettingsListReveal } from '../section-layout/settings-list-scroll'
import { useCallback, useEffect, useRef } from 'react'
import type { SettingsNavGroup } from '@/components/settings/navigation/settings-navigation-types'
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
import {
  getSettingsEntryHostSelection,
  getSettingsProjectSelectedSetup,
  type SettingsProjectHostSelection
} from '../navigation/settings-project-list'
import {
  buildSettingsProjectTree,
  createSettingsProjectHeaderRepoLookup
} from '../navigation/settings-project-tree'

export function useSettingsNavigationActions(
  model: Pick<
    SettingsStoreModel,
    | 'setHighlightedSettingsTarget'
    | 'generalSubPage'
    | 'setGeneralSubPage'
    | 'setMcpServerSubPage'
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
    setActiveSectionId,
    settingsNavigationTarget,
    settingsProjectList,
    setSettingsProjectHostSelection,
    setPendingNavRequestTick,
    setSettingsSearchQuery,
    settingsSearchQuery,
    releaseNativeAccounts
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
      setHighlightedSettingsTarget,
      setPendingNavRequestTick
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
    | 'repos'
    | 'projectGroups'
    | 'hookSettingsGroups'
    | 'settingsSearchQuery'
    | 'activeSectionId'
    | 'settingsProjectList'
    | 'settingsProjectHostSelection'
    | 'settingsProjectSetupSelection'
  >,
  navigation: Pick<
    SettingsNavigationModel,
    'navSections' | 'visibleNavSections' | 'neededSectionIds'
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
  const projectBySection = new Map(
    model.settingsProjectList.map((project) => [`repo-${project.representativeRepoId}`, project])
  )
  const activeProject = projectBySection.get(model.activeSectionId)
  const selection = activeProject
    ? getSettingsEntryHostSelection(
        activeProject,
        model.settingsProjectHostSelection,
        model.settingsProjectSetupSelection
      )
    : undefined
  const activeCheckout = activeProject
    ? getSettingsProjectSelectedSetup(activeProject.setups, selection?.hostId, selection?.setupId)
    : undefined
  const getHeaderRepo = createSettingsProjectHeaderRepoLookup(model.repos)
  const repoNavSections = navigation.navSections.flatMap((section) => {
    if (section.group !== 'repositories') {
      return []
    }
    const project = projectBySection.get(section.id)
    if (!project) {
      return []
    }
    const repo = getHeaderRepo(project)
    return [
      {
        ...section,
        badgeColor: repo?.badgeColor,
        repoIcon: repo?.repoIcon,
        upstream: repo?.upstream,
        project,
        activeCheckout: section.id === model.activeSectionId ? activeCheckout : undefined
      }
    ]
  })
  const projectTree = buildSettingsProjectTree({
    repoSections: repoNavSections,
    repos: model.repos,
    projectGroups: model.projectGroups,
    hookSettingsGroups: model.hookSettingsGroups
  })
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
    repoNavSections,
    projectTree,
    isSectionMounted,
    isFocusedShortcutsPane,
    isFocusedSetupGuidePane,
    isWidePluginsPane
  }
}

export type SettingsViewModel = ReturnType<typeof buildSettingsViewModel>
