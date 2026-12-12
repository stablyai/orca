import { cancelSettingsListReveal } from '../section-layout/settings-list-scroll'
import { resolveProjectSubPage } from '../repository/project/ProjectSettingsHub'
import { resolveGeneralSubPage } from '../general/general-sub-pages'
import { mcpServerSubPageFromNavigation } from '../mcp-servers/mcp-server-sub-page'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useEffect } from 'react'
import { ORCA_AUTOMATIC_UPDATE_PREPARE_EVENT } from '../../../../../shared/updater/updater-renderer-events'
import { toast } from 'sonner'
import { useAppStore } from '../../../store/index'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import { resolveAppearanceAccordionDeepLink } from '../appearance/appearance-usage-percentage-search'
import { closePluginIntegrationSettingsForTarget } from '../integrations/plugin-integration-navigation'
import { registerWindowCloseGuard } from '../../../app-shell/shutdown/window-close-request-coordinator'
import { isIntentionalAppRestartInProgress } from '@/app-shell/updates/updater-beforeunload'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { translate } from '@/i18n/i18n'
import {
  getSettingsTargetHostSelection,
  resolveSettingsTargetRepoId
} from '../navigation/settings-project-list'
import type { SettingsStoreModel } from './use-settings-store-model'
import type { SettingsInteractionController } from './use-settings-interaction-controller'
import {
  getSettingsSectionId,
  SHORTCUTS_ESCAPE_CONFIRM_TOAST_ID,
  SHORTCUTS_ESCAPE_CONFIRM_WINDOW_MS
} from '../navigation/settings-navigation-foundations'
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
    keybindings,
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
    promptDiscardSourceControlAiPromptChanges,
    searchInputRef,
    shortcutsEscapeConfirmUntilRef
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

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) {
        return
      }
      // Nested overlays own Escape before page navigation.
      if (hasVisibleOverlay()) {
        return
      }
      // IME composition owns Escape; ordinary controls may close Settings.
      if (event.isComposing) {
        return
      }
      if (activeSectionId === 'shortcuts') {
        event.preventDefault()
        const now = Date.now()
        if (now <= shortcutsEscapeConfirmUntilRef.current) {
          shortcutsEscapeConfirmUntilRef.current = 0
          toast.dismiss(SHORTCUTS_ESCAPE_CONFIRM_TOAST_ID)
          void closeSettingsPageWithPromptGuard()
          return
        }
        shortcutsEscapeConfirmUntilRef.current = now + SHORTCUTS_ESCAPE_CONFIRM_WINDOW_MS
        toast.info(
          translate(
            'auto.components.settings.Settings.acc7bbdefd',
            'Press ESC again to exit settings'
          ),
          {
            id: SHORTCUTS_ESCAPE_CONFIRM_TOAST_ID,
            duration: SHORTCUTS_ESCAPE_CONFIRM_WINDOW_MS,
            className: 'whitespace-nowrap'
          }
        )
        return
      }
      void closeSettingsPageWithPromptGuard()
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [activeSectionId, closeSettingsPageWithPromptGuard, shortcutsEscapeConfirmUntilRef])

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
    const handleFindShortcut = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) {
        return
      }
      if (!keybindingMatchesAction('settings.search', event, getShortcutPlatform(), keybindings)) {
        return
      }
      const input = searchInputRef.current
      if (!input) {
        return
      }
      event.preventDefault()
      input.focus()
      input.select()
    }

    document.addEventListener('keydown', handleFindShortcut)
    return () => document.removeEventListener('keydown', handleFindShortcut)
  }, [keybindings, searchInputRef])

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
    if (settingsNavigationTarget.intent === 'toggle' && activeSectionId === paneSectionId) {
      clearSettingsTarget()
      void closeSettingsPageWithPromptGuard(settingsNavigationTarget.pane)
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
    // Only the plugin's own target keeps its page; a provider's, or the bare pane, ends it.
    closePluginIntegrationSettingsForTarget(settingsNavigationTarget)
    cancelSettingsListReveal()
    consumeSettingsNavigation(settingsNavigationTarget)
    // A newer navigation supersedes any focus an earlier deep link is still waiting to give.
    cancelPendingSettingsTargetFocus({ pendingFocusTargetRef, pendingFocusWatchRef })
    pendingNavSectionRef.current = paneSectionId
    pendingScrollTargetRef.current =
      settingsNavigationTarget.pane === 'bots' || settingsNavigationTarget.pane === 'mcp-servers'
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
    settingsNavigationTarget
  ])
}
