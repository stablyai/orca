import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { routeAppViewToMainWindow } from '@/lib/workspace/ownership/route-app-view-to-main-window'
import type { UISlice, UISliceGet, UISliceSet } from './ui-slice-contract'
import {
  appendHistoryEntry,
  getHistoryEntryKey,
  isNavigableHistoryEntry,
  rewindHistoryIndexPastView,
  type WorktreeNavHistoryEntry
} from './workspace-navigation-history'
import { isSettingsNavigationTarget } from '../../../components/settings/navigation/settings-navigation-types'
import { isFloatingWorkspaceInSettings } from '../../../../../shared/settings/floating-workspace-cohort'

export function createUiSettingsActions(set: UISliceSet, get: UISliceGet): Partial<UISlice> {
  return {
    openSettingsPage: () => {
      if (!isMainWindow()) {
        // Settings opens in the main window for all secondary windows (plan §1.3), re-creating main if closed.
        const target = get().settingsNavigationTarget
        if (target) {
          set({ settingsNavigationTarget: null })
        }
        routeAppViewToMainWindow({
          view: 'settings',
          ...(target ? { settingsTarget: target } : {})
        })
        return
      }
      // Why: settings search is a transient filter; opening Settings shouldn't inherit hidden sections from last visit.
      get().setSettingsSearchQuery('')
      set((state) => {
        const current = state.worktreeNavHistory[state.worktreeNavHistoryIndex]
        // Why: close restores this once the history cap has evicted it; a pane is never an origin.
        const origin = typeof current === 'object' && current.kind === 'settings' ? null : current
        return {
          activeView: 'settings',
          settingsHistorySectionRequest: null,
          historyEntryBeforeSettings:
            state.activeView === 'settings' ? state.historyEntryBeforeSettings : (origin ?? null),
          // Why: preserve the originating view so Settings back returns there (e.g. in-progress draft), not always terminal.
          previousViewBeforeSettings:
            state.activeView === 'settings' ? state.previousViewBeforeSettings : state.activeView
        }
      })
    },
    closeSettingsPage: () =>
      set((state) => {
        const index = rewindHistoryIndexPastView(state, 'settings')
        const left = state.historyEntryBeforeSettings
        const entries = state.worktreeNavHistory
        const isLeft = (entry?: WorktreeNavHistoryEntry): boolean =>
          entry !== undefined &&
          left !== null &&
          getHistoryEntryKey(entry) === getHistoryEntryKey(left)
        // Why: look past this Settings' panes and the steps Back/Forward skip for the view Settings left.
        const shown = { ...state, activeView: state.previousViewBeforeSettings }
        const skip = (entry?: WorktreeNavHistoryEntry): boolean =>
          entry !== undefined &&
          !isLeft(entry) &&
          ((typeof entry === 'object' && entry.kind === 'settings') ||
            !isNavigableHistoryEntry(entry, shown))
        let behind = index
        while (skip(entries[behind])) {
          behind--
        }
        let ahead = state.worktreeNavHistoryIndex + 1
        while (skip(entries[ahead])) {
          ahead++
        }
        // Why: Settings closes to the view it left, which need not be the entry behind it.
        const history =
          left === null
            ? { worktreeNavHistoryIndex: index }
            : isLeft(entries[behind])
              ? { worktreeNavHistoryIndex: behind }
              : isLeft(entries[ahead])
                ? { worktreeNavHistoryIndex: ahead }
                : appendHistoryEntry(state, left)
        return {
          ...history,
          activeView: state.previousViewBeforeSettings,
          settingsHistorySectionRequest: null,
          historyEntryBeforeSettings: null
        }
      }),
    settingsNavigationTarget: null,
    settingsHistorySectionRequest: null,
    historyEntryBeforeSettings: null,
    openSettingsTarget: (target) => {
      if (!isSettingsNavigationTarget(target)) {
        if (import.meta.env.DEV) {
          throw new TypeError('openSettingsTarget received an invalid navigation target')
        }
        return
      }
      // New profiles never get this section, so a link to it falls back to the default section.
      if (target.pane === 'floating-workspace' && !isFloatingWorkspaceInSettings(get().settings)) {
        set({ settingsNavigationTarget: { pane: 'general', repoId: null } })
        return
      }
      set({ settingsNavigationTarget: target })
    },
    clearSettingsTarget: () => set({ settingsNavigationTarget: null }),
    lastSettingsSectionId: 'general',
    setLastSettingsSectionId: (sectionId) => set({ lastSettingsSectionId: sectionId }),
    settingsProjectHostSelection: {},
    settingsProjectSetupSelection: {},
    // Keep project host selection renderer-only; neither direct nor debounced persistence includes it.
    setSettingsProjectHostSelection: (selectionKey, hostId, setupId) =>
      set((s) => {
        const nextSetupSelections = { ...s.settingsProjectSetupSelection }
        if (setupId) {
          nextSetupSelections[selectionKey] = setupId
        } else {
          delete nextSetupSelections[selectionKey]
        }
        if (
          s.settingsProjectHostSelection[selectionKey] === hostId &&
          s.settingsProjectSetupSelection[selectionKey] === setupId &&
          Object.keys(s.settingsProjectHostSelection).at(-1) === selectionKey
        ) {
          return s
        }
        // Reinsert so equivalent project/checkout keys resolve to the latest explicit pick.
        const nextHostSelections = { ...s.settingsProjectHostSelection }
        delete nextHostSelections[selectionKey]
        nextHostSelections[selectionKey] = hostId
        return {
          settingsProjectHostSelection: nextHostSelections,
          settingsProjectSetupSelection: nextSetupSelections
        }
      }),
    appearanceAccordionDeepLink: null,
    setAppearanceAccordionDeepLink: (section) => set({ appearanceAccordionDeepLink: section }),
    clearAppearanceAccordionDeepLink: () => set({ appearanceAccordionDeepLink: null })
  }
}
