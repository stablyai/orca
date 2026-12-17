import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { routeAppViewToMainWindow } from '@/lib/workspace/ownership/route-app-view-to-main-window'
import type { UISlice, UISliceGet, UISliceSet } from './ui-slice-contract'
import { rewindHistoryIndexPastView } from './workspace-navigation-history'
import { isAutomationsHistoryEntry } from './automations-page-location'
import { appendAutomationsPageEntry } from './automations-page-history'

export function createUiViewActions(set: UISliceSet, get: UISliceGet): Partial<UISlice> {
  return {
    openActivityPage: () => {
      if (!isMainWindow()) {
        routeAppViewToMainWindow({ view: 'activity' })
        return
      }
      set((state) => ({
        activeView: 'activity',
        previousViewBeforeActivity:
          state.activeView === 'activity' ? state.previousViewBeforeActivity : state.activeView
      }))
    },
    closeActivityPage: () =>
      set((state) => ({
        activeView: state.previousViewBeforeActivity
      })),
    selectedAutomationId: null,
    setSelectedAutomationId: (id) => set({ selectedAutomationId: id }),
    pendingAutomationRunNavigation: null,
    setPendingAutomationRunNavigation: (navigation) =>
      set({ pendingAutomationRunNavigation: navigation }),
    automationsPageLocationRequest: null,
    setAutomationsPageLocationRequest: (location) =>
      set({ automationsPageLocationRequest: location }),
    recordAutomationsPageVisit: (location) => {
      // Why: replaying an entry must not record it again and truncate the forward stack.
      if (get().isNavigatingHistory) {
        set({ automationsPageNextVisitMode: 'push' })
        return
      }
      set((state) => ({
        ...appendAutomationsPageEntry(state, location, state.automationsPageNextVisitMode),
        automationsPageNextVisitMode: 'push'
      }))
    },
    automationsPageNextVisitMode: 'push',
    setAutomationsPageNextVisitMode: (mode) => set({ automationsPageNextVisitMode: mode }),
    automationsPageFocusTitleOnOpen: false,
    setAutomationsPageFocusTitleOnOpen: (value) => set({ automationsPageFocusTitleOnOpen: value }),
    openAutomationsPage: () => {
      if (!isMainWindow()) {
        routeAppViewToMainWindow({ view: 'automations' })
        return
      }
      const state = get()
      // Why: an open page already recorded its sub-page; a second sentinel would be a dead Back step.
      if (
        state.activeView !== 'automations' ||
        !isAutomationsHistoryEntry(state.worktreeNavHistory[state.worktreeNavHistoryIndex])
      ) {
        state.recordViewVisit('automations')
      }
      // Why: a bot's filter request is for the visit that set it, never a later ordinary open.
      set({
        automationsPageNextVisitMode: 'push',
        automationsPageFocusTitleOnOpen: true,
        automationsPageBotFilterRequest: null
      })
      set((state) => ({
        activeView: 'automations',
        previousViewBeforeAutomations:
          state.activeView === 'automations'
            ? state.previousViewBeforeAutomations
            : state.activeView
      }))
    },
    automationsPageBotFilterRequest: null,
    setAutomationsPageBotFilterRequest: (bot) => set({ automationsPageBotFilterRequest: bot }),
    closeAutomationsPage: () =>
      set((state) => ({
        activeView: state.previousViewBeforeAutomations,
        automationsPageBotFilterRequest: null,
        worktreeNavHistoryIndex: rewindHistoryIndexPastView(state, 'automations'),
        automationsPageNextVisitMode: 'push'
      })),
    openSpacePage: () => {
      get().recordFeatureInteraction?.('workspace-cleanup')
      if (typeof window !== 'undefined' && window.api?.workspaceSpace?.openWindow) {
        void window.api.workspaceSpace.openWindow()
        return
      }
      set((state) => ({
        activeView: 'space',
        previousViewBeforeSpace:
          state.activeView === 'space' ? state.previousViewBeforeSpace : state.activeView
      }))
      void get().hydrateWorkspaceSpaceFromCache?.()
    },
    closeSpacePage: () =>
      set((state) => ({
        activeView: state.previousViewBeforeSpace
      })),
    openSkillsPage: () => {
      if (!isMainWindow()) {
        routeAppViewToMainWindow({ view: 'skills' })
        return
      }
      get().recordViewVisit('skills')
      set((state) => ({
        activeView: 'skills',
        previousViewBeforeSkills:
          state.activeView === 'skills' ? state.previousViewBeforeSkills : state.activeView
      }))
    },
    closeSkillsPage: () =>
      set((state) => ({
        activeView: state.previousViewBeforeSkills,
        worktreeNavHistoryIndex: rewindHistoryIndexPastView(state, 'skills')
      })),
    botTemplateSelected: null,
    selectBotTemplate: (templateId) => set({ botTemplateSelected: templateId }),
    openSkillShare: (shareId) => {
      get().recordViewVisit('skills')
      set((state) => ({
        activeView: 'skills',
        previousViewBeforeSkills:
          state.activeView === 'skills' ? state.previousViewBeforeSkills : state.activeView,
        pendingSkillShareId: shareId
      }))
    },
    clearPendingSkillShare: () => set({ pendingSkillShareId: null }),
    openSkillsSharedLinks: () => {
      get().recordViewVisit('skills')
      set((state) => ({
        activeView: 'skills',
        previousViewBeforeSkills:
          state.activeView === 'skills' ? state.previousViewBeforeSkills : state.activeView,
        pendingSkillsSharedView: true
      }))
    },
    clearPendingSkillsSharedView: () => set({ pendingSkillsSharedView: false }),
    openArtifactsPage: () => {
      if (!isMainWindow()) {
        routeAppViewToMainWindow({ view: 'artifacts' })
        return
      }
      get().recordViewVisit('artifacts')
      set((state) => ({
        activeView: 'artifacts',
        previousViewBeforeArtifacts:
          state.activeView === 'artifacts' ? state.previousViewBeforeArtifacts : state.activeView
      }))
    },
    closeArtifactsPage: () =>
      set((state) => ({
        activeView: state.previousViewBeforeArtifacts,
        worktreeNavHistoryIndex: rewindHistoryIndexPastView(state, 'artifacts')
      })),
    openMobilePage: () => {
      if (!isMainWindow()) {
        routeAppViewToMainWindow({ view: 'mobile' })
        return
      }
      set((state) => ({
        activeView: 'mobile',
        previousViewBeforeMobile:
          state.activeView === 'mobile' ? state.previousViewBeforeMobile : state.activeView
      }))
    },
    closeMobilePage: () =>
      set((state) => ({
        activeView: state.previousViewBeforeMobile
      })),
    openHarnessPage: () =>
      set((state) => ({
        activeView: 'harness',
        previousViewBeforeHarness:
          state.activeView === 'harness' ? state.previousViewBeforeHarness : state.activeView
      })),
    closeHarnessPage: () =>
      set((state) => ({
        activeView: state.previousViewBeforeHarness
      })),
    openRemoteDesktopPage: (hostId, label) =>
      set((state) => ({
        activeView: 'remote-desktop',
        remoteDesktopPage: { hostId, label },
        previousViewBeforeRemoteDesktop:
          state.activeView === 'remote-desktop'
            ? state.previousViewBeforeRemoteDesktop
            : state.activeView
      })),
    closeRemoteDesktopPage: () =>
      set((state) => ({
        activeView: state.previousViewBeforeRemoteDesktop,
        remoteDesktopPage: null
      })),
    openPluginsPage: () => {
      if (!isMainWindow()) {
        routeAppViewToMainWindow({ view: 'plugins' })
        return
      }
      set((state) => ({
        activeView: 'plugins',
        previousViewBeforePlugins:
          state.activeView === 'plugins' ? state.previousViewBeforePlugins : state.activeView
      }))
    },
    closePluginsPage: () =>
      set((state) => ({
        activeView: state.previousViewBeforePlugins
      })),
    setNewWorkspaceDraft: (draft) => set({ newWorkspaceDraft: draft }),
    clearNewWorkspaceDraft: () => set({ newWorkspaceDraft: null })
  }
}
