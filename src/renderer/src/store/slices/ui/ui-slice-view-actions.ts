import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { routeAppViewToMainWindow } from '@/lib/workspace/ownership/route-app-view-to-main-window'
import type { UISlice } from './ui-slice-contract'
import { rewindHistoryIndexPastView, viewOfHistoryEntry } from './workspace-navigation-history'
import { historyIndexAfterClosingTo } from './closed-page-history-index'
import { isAutomationsHistoryEntry } from './automations-page-location'
import { appendAutomationsPageEntry } from './automations-page-history'
import type { AppState, AppStoreGet, AppStoreSet } from '../../types'

/** Where each page closes to. */
const CLOSES_TO = {
  settings: 'previousViewBeforeSettings',
  tasks: 'previousViewBeforeTasks',
  activity: 'previousViewBeforeActivity',
  automations: 'previousViewBeforeAutomations',
  artifacts: 'previousViewBeforeArtifacts',
  skills: 'previousViewBeforeSkills',
  space: 'previousViewBeforeSpace',
  mobile: 'previousViewBeforeMobile',
  fleet: 'previousViewBeforeFleet'
} as const

/** The view Plugins opened over, unless closing on from it never reaches the workspace. */
function pluginsOpener(state: AppState): AppState['activeView'] | null {
  const passed = new Set<AppState['activeView']>()
  let view: AppState['activeView'] = state.previousViewBeforePlugins
  while (view !== 'terminal' && view !== 'plugins') {
    if (passed.has(view)) {
      return null
    }
    passed.add(view)
    view = state[CLOSES_TO[view]]
  }
  return view === 'terminal' ? state.previousViewBeforePlugins : null
}

export function createUiViewActions(set: AppStoreSet, get: AppStoreGet): Partial<UISlice> {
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
        worktreeNavHistoryIndex: historyIndexAfterClosingTo(
          state,
          state.previousViewBeforeAutomations,
          rewindHistoryIndexPastView(state, 'automations')
        ),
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
      if (!get().settings?.skillsPageAvailable) {
        return
      }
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
        worktreeNavHistoryIndex: historyIndexAfterClosingTo(
          state,
          state.previousViewBeforeSkills,
          rewindHistoryIndexPastView(state, 'skills')
        )
      })),
    botTemplateSelected: null,
    selectBotTemplate: (templateId) => set({ botTemplateSelected: templateId }),
    openSkillShare: (shareId) => {
      if (!get().settings?.skillsPageAvailable) {
        return
      }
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
      if (!get().settings?.skillsPageAvailable) {
        return
      }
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
        worktreeNavHistoryIndex: historyIndexAfterClosingTo(
          state,
          state.previousViewBeforeArtifacts,
          rewindHistoryIndexPastView(state, 'artifacts')
        )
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
    openFleetPage: (request) =>
      set((state) => ({
        activeView: 'fleet',
        fleetView: {
          target: request?.target ?? { kind: 'local' },
          intent: request?.intent ?? null,
          label: request?.label ?? null,
          hostId: request?.hostId ?? null,
          seq: state.fleetView.seq + 1
        },
        previousViewBeforeFleet:
          state.activeView === 'fleet' ? state.previousViewBeforeFleet : state.activeView
      })),
    closeFleetPage: () =>
      set((state) => ({
        activeView: state.previousViewBeforeFleet
      })),
    openPluginsPage: () => {
      if (!isMainWindow()) {
        routeAppViewToMainWindow({ view: 'plugins' })
        return
      }
      get().recordViewVisit('plugins')
      set((state) => ({
        activeView: 'plugins',
        previousViewBeforePlugins:
          state.activeView === 'plugins' ? state.previousViewBeforePlugins : state.activeView
      }))
    },
    closePluginsPage: () =>
      set((state) => {
        const { worktreeNavHistory: history, worktreeNavHistoryIndex: cursor } = state
        const index = rewindHistoryIndexPastView(state, 'plugins')
        // Back can replay a visit older than the recorded opener; then only history knows what was behind it.
        const opener = cursor === history.length - 1 ? pluginsOpener(state) : null
        const landed = index === cursor ? 'terminal' : viewOfHistoryEntry(history[index])
        const activeView = opener ?? landed
        return {
          activeView,
          worktreeNavHistoryIndex: historyIndexAfterClosingTo(state, activeView, index)
        }
      })
  }
}
