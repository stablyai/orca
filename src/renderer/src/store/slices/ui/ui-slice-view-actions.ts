import type { UISlice, UISliceGet, UISliceSet } from './ui-slice-contract'
import {
  canGoBackWorktreeHistory,
  rewindHistoryIndexPastView
} from './workspace-navigation-history'
import { isAutomationsHistoryEntry } from './automations-page-location'
import { appendAutomationsPageEntry } from './automations-page-history'

export function createUiViewActions(set: UISliceSet, get: UISliceGet): Partial<UISlice> {
  return {
    openActivityPage: () => {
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
    },
    closeSpacePage: () =>
      set((state) => ({
        activeView: state.previousViewBeforeSpace
      })),
    openSkillsPage: () => {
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
    openMobilePage: () =>
      set((state) => ({
        activeView: 'mobile',
        previousViewBeforeMobile:
          state.activeView === 'mobile' ? state.previousViewBeforeMobile : state.activeView
      })),
    closeMobilePage: () =>
      set((state) => ({
        activeView: state.previousViewBeforeMobile
      })),
    openPluginsPage: () =>
      set((state) => ({
        activeView: 'plugins',
        previousViewBeforePlugins:
          state.activeView === 'plugins' ? state.previousViewBeforePlugins : state.activeView
      })),
    closePluginsPage: () =>
      set((state) => ({
        activeView: state.previousViewBeforePlugins
      })),
    openPluginPage: (tabKey) => {
      const origin = get().activeView
      if (origin === tabKey) {
        return
      }
      get().recordViewVisit(tabKey)
      set((state) => ({
        activeView: tabKey,
        pluginPageOpenedFromPlugins:
          origin === 'plugins' ? { tabKey, historyIndex: state.worktreeNavHistoryIndex } : null
      }))
    },
    closePluginPage: () => {
      const state = get()
      const opened = state.pluginPageOpenedFromPlugins
      if (
        opened?.tabKey === state.activeView &&
        opened.historyIndex === state.worktreeNavHistoryIndex
      ) {
        // Why not openPluginsPage: that would make this page the view Plugins closes back to.
        set({ activeView: 'plugins', pluginPageOpenedFromPlugins: null })
        return
      }
      // A restored or revoked page may have no history to return to.
      if (canGoBackWorktreeHistory(state)) {
        state.goBackWorktree()
      } else {
        state.setActiveView('terminal')
      }
    },
    setNewWorkspaceDraft: (draft) => set({ newWorkspaceDraft: draft }),
    clearNewWorkspaceDraft: () => set({ newWorkspaceDraft: null })
  }
}
