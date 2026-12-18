import { findLastVisitedLiveWorkspaceId } from './workspace-navigation-history'
import type { UISlice, UISliceGet, UISliceSet } from './ui-slice-contract'
import { getSetupScriptPromptDismissalKey } from '../../../runtime/repo-hooks/setup-script-prompt'
import { syncPairedHostTopoHookTrustMutation } from '../../../runtime/repo-hooks/remote-topo-hook-trust'
import {
  withTopoHookRepoAlwaysTrusted,
  withTopoHookScriptConfirmed
} from '../../../../../shared/workspace-setup/hooks/topo-hook-trust-entries'

export function createUiTrustActions(set: UISliceSet, get: UISliceGet): Partial<UISlice> {
  return {
    trustedTopoHooks: {},
    markTopoHookScriptConfirmed: (repoId, kind, contentHash, hostId) => {
      set((s) => {
        const next = withTopoHookScriptConfirmed(s.trustedTopoHooks, repoId, kind, contentHash)
        if (next === s.trustedTopoHooks) {
          return s
        }
        window.api.ui.set({ trustedTopoHooks: next }).catch(console.error)
        return { trustedTopoHooks: next }
      })
      syncPairedHostTopoHookTrustMutation(hostId, { action: 'confirm', repoId, kind, contentHash })
    },
    markTopoHookRepoAlwaysTrusted: (repoId, hostId) => {
      set((s) => {
        const next = withTopoHookRepoAlwaysTrusted(s.trustedTopoHooks, repoId)
        if (next === s.trustedTopoHooks) {
          return s
        }
        window.api.ui.set({ trustedTopoHooks: next }).catch(console.error)
        return { trustedTopoHooks: next }
      })
      syncPairedHostTopoHookTrustMutation(hostId, { action: 'alwaysTrust', repoId })
    },
    clearTopoHookTrustForRepo: (repoId, hostId, options) => {
      set((s) => {
        if (!(repoId in s.trustedTopoHooks)) {
          return s
        }
        const next = { ...s.trustedTopoHooks }
        delete next[repoId]
        window.api.ui.set({ trustedTopoHooks: next }).catch(console.error)
        return { trustedTopoHooks: next }
      })
      syncPairedHostTopoHookTrustMutation(hostId, { action: 'clear', repoId }, options)
    },
    setupScriptPromptDismissedRepoIds: [],
    dismissSetupScriptPrompt: (repoHostIdentity) =>
      set((s) => {
        const dismissalKey = getSetupScriptPromptDismissalKey(repoHostIdentity)
        if (!repoHostIdentity || s.setupScriptPromptDismissedRepoIds.includes(dismissalKey)) {
          return s
        }
        const next = [...s.setupScriptPromptDismissedRepoIds, dismissalKey]
        window.api.ui.set({ setupScriptPromptDismissedRepoIds: next }).catch(console.error)
        return { setupScriptPromptDismissedRepoIds: next }
      }),
    setupGuideSidebarDismissed: false,
    setSetupGuideSidebarDismissed: (dismissed) =>
      set((s) => {
        if (s.setupGuideSidebarDismissed === dismissed) {
          return s
        }
        window.api.ui.set({ setupGuideSidebarDismissed: dismissed }).catch(console.error)
        return { setupGuideSidebarDismissed: dismissed }
      }),
    setupGuideBrowserMilestoneMigrated: true,
    setupGuideBrowserMilestoneLegacyComplete: false,
    markSetupGuideBrowserMilestoneMigrated: (legacyComplete) =>
      set((s) => {
        if (
          s.setupGuideBrowserMilestoneMigrated &&
          s.setupGuideBrowserMilestoneLegacyComplete === legacyComplete
        ) {
          return s
        }
        const updates = {
          setupGuideBrowserMilestoneMigrated: true,
          setupGuideBrowserMilestoneLegacyComplete: legacyComplete
        }
        window.api.ui.set(updates).catch(console.error)
        return updates
      }),
    browserImportHintHidden: false,
    setBrowserImportHintHidden: (hidden) =>
      set((s) => {
        if (s.browserImportHintHidden === hidden) {
          return s
        }
        window.api.ui.set({ browserImportHintHidden: hidden }).catch(console.error)
        return { browserImportHintHidden: hidden }
      }),
    mobileEmulatorTabIntroDismissed: false,
    dismissMobileEmulatorTabIntro: () =>
      set((s) => {
        if (s.mobileEmulatorTabIntroDismissed) {
          return s
        }
        window.api.ui.set({ mobileEmulatorTabIntroDismissed: true }).catch(console.error)
        return { mobileEmulatorTabIntroDismissed: true }
      }),
    mobileEmulatorAgentSetupDismissed: false,
    dismissMobileEmulatorAgentSetup: () =>
      set((s) => {
        if (s.mobileEmulatorAgentSetupDismissed) {
          return s
        }
        window.api.ui.set({ mobileEmulatorAgentSetupDismissed: true }).catch(console.error)
        return { mobileEmulatorAgentSetupDismissed: true }
      }),
    projectOrderManualDefaultNoticeDismissed: true,
    dismissProjectOrderManualDefaultNotice: () =>
      set((s) => {
        if (s.projectOrderManualDefaultNoticeDismissed) {
          return s
        }
        window.api.ui.set({ projectOrderManualDefaultNoticeDismissed: true }).catch(console.error)
        return { projectOrderManualDefaultNoticeDismissed: true }
      }),
    // Why: default true so pre-hydration / new sessions never flash the change notice before persistence resolves.
    usagePercentageDisplayChangeNoticeDismissed: true,
    dismissUsagePercentageDisplayChangeNotice: () =>
      set((s) => {
        if (s.usagePercentageDisplayChangeNoticeDismissed) {
          return s
        }
        window.api.ui
          .set({ usagePercentageDisplayChangeNoticeDismissed: true })
          .catch(console.error)
        return { usagePercentageDisplayChangeNoticeDismissed: true }
      }),
    statusBarCompactChangeNoticeDismissed: true,
    dismissStatusBarCompactChangeNotice: () =>
      set((s) => {
        if (s.statusBarCompactChangeNoticeDismissed) {
          return s
        }
        window.api.ui.set({ statusBarCompactChangeNoticeDismissed: true }).catch(console.error)
        return { statusBarCompactChangeNoticeDismissed: true }
      }),
    // Why default false: no later nudge may show before hydration reads the persisted flag.
    onboardingSettled: false,
    usageEmptyStateDismissed: false,
    dismissUsageEmptyState: () =>
      set((s) => {
        if (s.usageEmptyStateDismissed) {
          return s
        }
        window.api.ui.set({ usageEmptyStateDismissed: true }).catch(console.error)
        return { usageEmptyStateDismissed: true }
      }),
    // Why default true: nothing may toast before hydration reads the persisted flag.
    codexTerminalServerIsolationNoticeSeen: true,
    markCodexTerminalServerIsolationNoticeSeen: () =>
      set((s) => {
        if (s.codexTerminalServerIsolationNoticeSeen) {
          return s
        }
        window.api.ui.set({ codexTerminalServerIsolationNoticeSeen: true }).catch(console.error)
        return { codexTerminalServerIsolationNoticeSeen: true }
      }),
    botFollowUpsChangeNoticeSeen: true,
    markBotFollowUpsChangeNoticeSeen: () =>
      set((s) => {
        if (s.botFollowUpsChangeNoticeSeen) {
          return s
        }
        window.api.ui.set({ botFollowUpsChangeNoticeSeen: true }).catch(console.error)
        return { botFollowUpsChangeNoticeSeen: true }
      }),
    // Why default true: only a hydrated new profile's explicit false holds back the first prompt.
    localBaseRefSuggestionFirstSkipped: true,
    markLocalBaseRefSuggestionFirstSkipped: () =>
      set((s) => {
        if (s.localBaseRefSuggestionFirstSkipped) {
          return s
        }
        window.api.ui.set({ localBaseRefSuggestionFirstSkipped: true }).catch(console.error)
        return { localBaseRefSuggestionFirstSkipped: true }
      }),
    codexSharedSettingsNoticeSeen: true,
    markCodexSharedSettingsNoticeSeen: () =>
      set((s) => {
        if (s.codexSharedSettingsNoticeSeen) {
          return s
        }
        window.api.ui.set({ codexSharedSettingsNoticeSeen: true }).catch(console.error)
        return { codexSharedSettingsNoticeSeen: true }
      }),
    worktreeCardsIntroNoticeSeen: true,
    markWorktreeCardsIntroNoticeSeen: () =>
      set((s) => {
        if (s.worktreeCardsIntroNoticeSeen) {
          return s
        }
        window.api.ui.set({ worktreeCardsIntroNoticeSeen: true }).catch(console.error)
        return { worktreeCardsIntroNoticeSeen: true }
      }),
    worktreeCardsV2IntroNoticeSeen: true,
    markWorktreeCardsV2IntroNoticeSeen: () =>
      set((s) => {
        if (s.worktreeCardsV2IntroNoticeSeen) {
          return s
        }
        window.api.ui.set({ worktreeCardsV2IntroNoticeSeen: true }).catch(console.error)
        return { worktreeCardsV2IntroNoticeSeen: true }
      }),
    worktreeCardsMinimalDisplayIntroSeen: true,
    markWorktreeCardsMinimalDisplayIntroSeen: () =>
      set((s) => {
        if (s.worktreeCardsMinimalDisplayIntroSeen) {
          return s
        }
        window.api.ui.set({ worktreeCardsMinimalDisplayIntroSeen: true }).catch(console.error)
        return { worktreeCardsMinimalDisplayIntroSeen: true }
      }),
    appRailIntroSeen: true,
    markAppRailIntroSeen: async () => {
      await window.api.ui.set({ appRailIntroSeen: true })
      set({ appRailIntroSeen: true })
    },
    appRailIntroStage: null,
    appRailPreview: null,
    setAppRailIntroStage: (stage) =>
      set((s) => ({
        appRailIntroStage: stage,
        appRailPreview:
          stage === 'preview'
            ? {
                activeView: s.activeView,
                sidebarOpen: s.sidebarOpen,
                sidebarBody: s.sidebarBody,
                workspaceIdAtCursor: findLastVisitedLiveWorkspaceId(
                  s.worktreeNavHistory,
                  s.worktreeNavHistoryIndex,
                  s
                ),
                history: {
                  worktreeNavHistory: s.worktreeNavHistory,
                  worktreeNavHistoryIndex: s.worktreeNavHistoryIndex
                },
                page: {
                  previousViewBeforeTasks: s.previousViewBeforeTasks,
                  previousViewBeforeAutomations: s.previousViewBeforeAutomations,
                  previousViewBeforeSettings: s.previousViewBeforeSettings,
                  previousViewBeforeActivity: s.previousViewBeforeActivity,
                  previousViewBeforeSpace: s.previousViewBeforeSpace,
                  previousViewBeforeMobile: s.previousViewBeforeMobile,
                  previousViewBeforeSkills: s.previousViewBeforeSkills,
                  previousViewBeforePlugins: s.previousViewBeforePlugins,
                  previousViewBeforeArtifacts: s.previousViewBeforeArtifacts,
                  previousViewBeforeHarness: s.previousViewBeforeHarness,
                  previousViewBeforeRemoteDesktop: s.previousViewBeforeRemoteDesktop,
                  taskPageData: s.taskPageData,
                  githubTaskDrawerWorkItem: s.githubTaskDrawerWorkItem,
                  automationsPageBotFilterRequest: s.automationsPageBotFilterRequest,
                  automationsPageLocationRequest: s.automationsPageLocationRequest,
                  pendingAutomationRunNavigation: s.pendingAutomationRunNavigation
                },
                startedAt: Date.now(),
                saving: false,
                preferences: {},
                preferenceEdits: new Map<string, symbol>()
              }
            : null
      })),
    updateAppRailPreferences: (updates) => {
      const state = get()
      const preview = state.appRailPreview
      if (!preview) {
        void state.updateSettings(updates)
      } else if (!preview.saving) {
        const preferenceEdits = new Map(preview.preferenceEdits)
        for (const key of Object.keys(updates)) {
          preferenceEdits.set(key, Symbol())
        }
        set({
          appRailPreview: {
            ...preview,
            preferenceEdits,
            preferences: { ...preview.preferences, ...updates }
          }
        })
      }
    },
    worktreeCardsIntroChoice: null,
    setWorktreeCardsIntroChoice: (choice) => set({ worktreeCardsIntroChoice: choice }),
    worktreeCardsMinimalDisplayIntroOpen: false,
    setWorktreeCardsMinimalDisplayIntroOpen: (open) =>
      set({ worktreeCardsMinimalDisplayIntroOpen: open }),
    worktreeCardsIntroKeptHintOpen: false,
    setWorktreeCardsIntroKeptHintOpen: (open) => set({ worktreeCardsIntroKeptHintOpen: open }),
    claudeDiffPanelNoticeSeen: true,
    markClaudeDiffPanelNoticeSeen: () =>
      set((s) => {
        if (s.claudeDiffPanelNoticeSeen) {
          return s
        }
        window.api.ui.set({ claudeDiffPanelNoticeSeen: true }).catch(console.error)
        return { claudeDiffPanelNoticeSeen: true }
      })
  }
}
