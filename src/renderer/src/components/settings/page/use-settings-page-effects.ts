import { cancelSettingsListReveal } from '../section-layout/settings-list-scroll'
import { resolveProjectSubPage } from '../repository/project/ProjectSettingsHub'
import { resolveGeneralSubPage } from '../general/general-sub-pages'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useEffect } from 'react'
import { useSettingsKeyboardEffects } from './use-settings-keyboard-effects'
import { ORCA_AUTOMATIC_UPDATE_PREPARE_EVENT } from '../../../../../shared/updater/updater-renderer-events'
import { useAppStore } from '../../../store/index'
import { resolveAppearanceAccordionDeepLink } from '../appearance/appearance-usage-percentage-search'
import { registerWindowCloseGuard } from '../../../app-shell/shutdown/window-close-request-coordinator'
import { isIntentionalAppRestartInProgress } from '@/app-shell/updates/updater-beforeunload'
import { translate } from '@/i18n/i18n'
import {
  getSettingsTargetHostSelection,
  resolveSettingsTargetRepoId
} from '../navigation/settings-project-list'
import type { SettingsStoreModel } from './use-settings-store-model'
import type { SettingsInteractionController } from './use-settings-interaction-controller'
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
    settingsNavigationTarget,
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
    claimDestinationGeneration,
    navDrawerRef,
    promptDiscardSourceControlAiPromptChanges
  } = interactions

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

  useSettingsKeyboardEffects(model, interactions)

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
    if (!settings || !settingsNavigationTarget) {
      return
    }

    const paneSectionId = getSettingsSectionId(
      settingsNavigationTarget.pane,
      settingsNavigationTarget.repoId,
      repoIdToRepresentative,
      settingsNavigationTarget.sectionId
    )
    // An in-place deep link is new authority: the compact drawer closes first and the route owns focus.
    const drawer = navDrawerRef.current?.isCompact() ? navDrawerRef.current : null
    const token = drawer?.beginAction() ?? null
    if (drawer && token !== null) {
      drawer.close('navigation', { owner: token })
    }
    if (settingsNavigationTarget.intent === 'toggle' && activeSectionId === paneSectionId) {
      clearSettingsTarget()
      void closeSettingsPageWithPromptGuard()
      // If the leave guard is cancelled, Settings stays: place focus once its dialog has released it.
      if (drawer && token !== null) {
        drawer.requestFocus(drawer.pickChain(), { token, ready: 'contentInteractive' })
      }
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
      const id = settingsNavigationTarget.sectionId
      const host = runtimeTargetEnvironmentId(
        settingsNavigationTarget.hostScope ?? settingsHostScope.target
      )
      setMcpServerSubPage(
        id
          ? { id, title: translate('settings.mcpServers.serverFallbackTitle', 'MCP server'), host }
          : null
      )
    }
    cancelSettingsListReveal()
    consumeSettingsNavigation(settingsNavigationTarget)
    // A newer navigation supersedes any focus an earlier deep link is still waiting to give.
    cancelPendingSettingsTargetFocus({ pendingFocusTargetRef, pendingFocusWatchRef })
    const gen = claimDestinationGeneration()
    pendingNavSectionRef.current = paneSectionId
    pendingScrollTargetRef.current =
      settingsNavigationTarget.pane === 'bots' || settingsNavigationTarget.pane === 'mcp-servers'
        ? paneSectionId
        : (settingsNavigationTarget.sectionId ?? paneSectionId)
    if (settingsNavigationTarget.focusFirstControl && settingsNavigationTarget.sectionId) {
      holdSettingsTargetFocusRequest(
        { pendingFocusTargetRef, pendingFocusWatchRef },
        settingsNavigationTarget.sectionId,
        gen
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
    if (drawer && token !== null) {
      drawer.requestFocus(drawer.pickChain(), { token, ready: 'drawerClosed' })
    }
  }, [
    claimDestinationGeneration,
    navDrawerRef,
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
    settingsNavigationTarget
  ])
}
