import { cancelSettingsListReveal } from '../section-layout/settings-list-scroll'
import { resolveProjectSubPage } from '../repository/project/ProjectSettingsHub'
import { useOrcaCloudProjectsAvailable } from '../repository/project/orca-cloud/use-orca-cloud-project'
import { resolveCloudEnvironmentsTarget } from '../orca-cloud/orca-cloud-environments-move'
import { MCP_SERVERS_ORCA_CLOUD_ANCHOR } from '../orca-cloud/orca-cloud-settings-anchors'
import { resolveGeneralSubPage } from '../general/general-sub-pages'
import { mcpServerSubPageFromNavigation } from '../mcp-servers/mcp-server-sub-page'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useEffect } from 'react'
import { useSettingsKeyboardNavigation } from '../navigation/use-settings-keyboard-navigation'
import { ORCA_AUTOMATIC_UPDATE_PREPARE_EVENT } from '../../../../../shared/updater/updater-renderer-events'
import { useAppStore } from '../../../store/index'
import { resolveAppearanceAccordionDeepLink } from '../appearance/appearance-usage-percentage-search'
import { registerWindowCloseGuard } from '../../../app-shell/shutdown/window-close-request-coordinator'
import { isIntentionalAppRestartInProgress } from '@/app-shell/updates/updater-beforeunload'
import {
  getSettingsTargetHostSelection,
  resolveSettingsTargetRepoId
} from '../navigation/settings-project-list'
import type { SettingsStoreModel } from './use-settings-store-model'
import type { SettingsInteractionController } from './use-settings-interaction-controller'
import {
  resolveCloudSettingsNavigationTarget,
  usePublishSettingsActiveSection
} from './settings-page-cloud-navigation'
import { getSettingsSectionId } from '../navigation/settings-navigation-foundations'
import {
  cancelPendingSettingsTargetFocus,
  holdSettingsTargetFocusRequest
} from '../navigation/settings-target-focus'

export function useSettingsPageEffects(
  model: SettingsStoreModel,
  interactions: SettingsInteractionController
): void {
  const {
    activeSectionId,
    setGeneralSubPage,
    setMcpServerSubPage,
    setProjectSubPage,
    settingsHostScope,
    clearSettingsTarget,
    fetchKeybindings,
    fetchSettings,
    refreshModelStates,
    repoIdToHostSelection,
    repoIdToRepresentative,
    setHighlightedSettingsTarget,
    setMountedSectionIds,
    setQuickCommandAddIntentSignal,
    setRemoteServerAddIntentSignal,
    consumeSettingsNavigation,
    setSettingsProjectHostSelection,
    setSshHostAddIntentSignal,
    setPendingNavRequestTick,
    setVoiceModelStatesLoading,
    settings,
    settingsNavigationTarget: requestedNavigationTarget,
    orcaCloudApiAvailable,
    settingsProjectList,
    showDesktopOnlySettings
  } = model
  const {
    closeSettingsPageWithPromptGuard,
    hasUnsavedSourceControlAiPromptChangesRef,
    pendingNavSectionRef,
    pendingScrollTargetRef,
    pendingFocusTargetRef,
    pendingFocusWatchRef,
    promptDiscardSourceControlAiPromptChanges
  } = interactions
  // Where Cloud projects are served, old Cloud environments links open the project's Orca Cloud page.
  const cloudProjectsAvailable = useOrcaCloudProjectsAvailable()

  usePublishSettingsActiveSection(activeSectionId)

  useEffect(() => {
    if (activeSectionId !== 'general') {
      setGeneralSubPage(null)
    }
  }, [activeSectionId, setGeneralSubPage])

  // A server's page is one host's; another host or section goes back to the list.
  const settingsHostKey = runtimeTargetEnvironmentId(settingsHostScope.target)
  useEffect(() => {
    setMcpServerSubPage((page) =>
      page && activeSectionId === 'mcp-servers' && page.host === settingsHostKey ? page : null
    )
  }, [activeSectionId, settingsHostKey, setMcpServerSubPage])

  useEffect(() => {
    fetchSettings()
    fetchKeybindings()
  }, [fetchKeybindings, fetchSettings])

  useEffect(() => {
    if (!showDesktopOnlySettings) {
      setVoiceModelStatesLoading(false)
      return
    }
    let canceled = false
    // An empty pre-scan state does not mean speech models are missing.
    setVoiceModelStatesLoading(true)
    void refreshModelStates().finally(() => {
      if (!canceled) {
        setVoiceModelStatesLoading(false)
      }
    })
    return () => {
      canceled = true
    }
  }, [refreshModelStates, setVoiceModelStatesLoading, showDesktopOnlySettings])

  useSettingsKeyboardNavigation(model, interactions)

  // Use the discard dialog for close/quit; a bare unload veto offers no way to resolve dirty state.
  useEffect(() => {
    const protectDraft = (event: Event): void => {
      if (hasUnsavedSourceControlAiPromptChangesRef.current) {
        event.preventDefault()
      }
    }
    window.addEventListener(ORCA_AUTOMATIC_UPDATE_PREPARE_EVENT, protectDraft)
    const unregisterCloseGuard = registerWindowCloseGuard(() => {
      if (isIntentionalAppRestartInProgress()) {
        return true
      }
      if (!hasUnsavedSourceControlAiPromptChangesRef.current) {
        return true
      }
      return promptDiscardSourceControlAiPromptChanges()
    })
    return () => {
      unregisterCloseGuard()
      window.removeEventListener(ORCA_AUTOMATIC_UPDATE_PREPARE_EVENT, protectDraft)
    }
  }, [hasUnsavedSourceControlAiPromptChangesRef, promptDiscardSourceControlAiPromptChanges])

  useEffect(() => {
    if (!settings || !requestedNavigationTarget) {
      return
    }
    // Until main says whether Cloud projects are served, an environments link can't know its page.
    if (
      requestedNavigationTarget.pane === 'cloud-environments' &&
      cloudProjectsAvailable === null
    ) {
      return
    }
    // Old links land where an Orca Cloud build moved their section.
    const settingsNavigationTarget = resolveCloudEnvironmentsTarget(
      resolveCloudSettingsNavigationTarget(
        requestedNavigationTarget,
        orcaCloudApiAvailable && showDesktopOnlySettings
      ),
      cloudProjectsAvailable,
      useAppStore.getState()
    )

    const paneSectionId = getSettingsSectionId(
      settingsNavigationTarget.pane,
      settingsNavigationTarget.repoId,
      repoIdToRepresentative,
      settingsNavigationTarget.sectionId
    )
    if (settingsNavigationTarget.intent === 'toggle' && activeSectionId === paneSectionId) {
      clearSettingsTarget()
      void closeSettingsPageWithPromptGuard()
      return
    }
    // Select the repo’s host before scrolling so host-specific anchors exist.
    const targetRepoId = resolveSettingsTargetRepoId(
      settingsNavigationTarget,
      repoIdToHostSelection.keys()
    )
    if (targetRepoId) {
      const hostSelection = settingsNavigationTarget.hostId
        ? getSettingsTargetHostSelection(
            settingsProjectList,
            targetRepoId,
            settingsNavigationTarget.hostId
          )
        : repoIdToHostSelection.get(targetRepoId)
      if (hostSelection) {
        setSettingsProjectHostSelection(
          hostSelection.selectionKey,
          hostSelection.hostId,
          hostSelection.setupId
        )
      }
    }
    if (settingsNavigationTarget.pane === 'repo') {
      setProjectSubPage(resolveProjectSubPage(settingsNavigationTarget.sectionId))
    } else if (settingsNavigationTarget.pane === 'general') {
      setGeneralSubPage(resolveGeneralSubPage(settingsNavigationTarget.sectionId))
    } else if (settingsNavigationTarget.pane === 'mcp-servers') {
      setMcpServerSubPage(
        mcpServerSubPageFromNavigation(settingsNavigationTarget, settingsHostScope.target)
      )
    }
    cancelSettingsListReveal()
    consumeSettingsNavigation(requestedNavigationTarget)
    // A newer navigation supersedes any focus an earlier deep link is still waiting to give.
    cancelPendingSettingsTargetFocus({ pendingFocusTargetRef, pendingFocusWatchRef })
    pendingNavSectionRef.current = paneSectionId
    // An MCP server id opens that server's page; only the Orca Cloud part's anchor is a scroll target.
    pendingScrollTargetRef.current =
      settingsNavigationTarget.pane === 'bots' ||
      (settingsNavigationTarget.pane === 'mcp-servers' &&
        settingsNavigationTarget.sectionId !== MCP_SERVERS_ORCA_CLOUD_ANCHOR)
        ? paneSectionId
        : (settingsNavigationTarget.sectionId ?? paneSectionId)
    if (settingsNavigationTarget.focusFirstControl && settingsNavigationTarget.sectionId) {
      holdSettingsTargetFocusRequest(
        { pendingFocusTargetRef, pendingFocusWatchRef },
        settingsNavigationTarget.sectionId
      )
    }
    setHighlightedSettingsTarget(
      settingsNavigationTarget.pane === 'developer-permissions' &&
        settingsNavigationTarget.sectionId
        ? { id: settingsNavigationTarget.sectionId }
        : null
    )

    if (settingsNavigationTarget.pane === 'appearance') {
      const accordion = resolveAppearanceAccordionDeepLink(settingsNavigationTarget.sectionId)
      if (accordion) {
        useAppStore.getState().setAppearanceAccordionDeepLink(accordion)
      }
    }
    if (settingsNavigationTarget.intent === 'add-quick-command') {
      setQuickCommandAddIntentSignal((signal) => signal + 1)
    } else if (settingsNavigationTarget.intent === 'add-ssh-host') {
      setSshHostAddIntentSignal((signal) => signal + 1)
    } else if (settingsNavigationTarget.intent === 'add-remote-orca-server') {
      setRemoteServerAddIntentSignal((signal) => signal + 1)
    }
    setMountedSectionIds((previous) => {
      if (previous.has(paneSectionId)) {
        return previous
      }
      return new Set(previous).add(paneSectionId)
    })
    // Pending refs cannot rerun scrolling; trigger a render even if visible sections stay unchanged.
    setPendingNavRequestTick((tick) => tick + 1)
    clearSettingsTarget()
  }, [
    activeSectionId,
    clearSettingsTarget,
    closeSettingsPageWithPromptGuard,
    pendingNavSectionRef,
    pendingScrollTargetRef,
    pendingFocusTargetRef,
    pendingFocusWatchRef,
    repoIdToHostSelection,
    repoIdToRepresentative,
    setHighlightedSettingsTarget,
    setMountedSectionIds,
    setPendingNavRequestTick,
    setQuickCommandAddIntentSignal,
    setRemoteServerAddIntentSignal,
    consumeSettingsNavigation,
    setGeneralSubPage,
    setMcpServerSubPage,
    setProjectSubPage,
    settingsHostScope.target,
    setSettingsProjectHostSelection,
    setSshHostAddIntentSignal,
    settings,
    settingsProjectList,
    requestedNavigationTarget,
    orcaCloudApiAvailable,
    cloudProjectsAvailable,
    showDesktopOnlySettings
  ])
}
