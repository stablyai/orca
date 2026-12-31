import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { routeAppViewToMainWindow } from '@/lib/workspace/ownership/route-app-view-to-main-window'
import { signalPageChosen } from '@/lib/workspace/activation/workspace-activation-signal'
import type { UISlice } from './ui-slice-contract'
import { isSettingsNavigationTarget } from '../../../components/settings/navigation/settings-navigation-types'
import { isFloatingWorkspaceInSettings } from '#shared/settings/floating-workspace-cohort'
import type { AppStoreGet, AppStoreSet } from '../../types'
import { createEditorFocusRequest } from '../editor/focus/editor-focus-reveal'
import { isEditorTabContentType } from '../editor/tabs/editor-tab-content-type'

export function createUiSettingsActions(set: AppStoreSet, get: AppStoreGet): Partial<UISlice> {
  return {
    openSettingsPage: () => {
      if (!isMainWindow()) {
        // Settings opens in the main window for all secondary windows, re-creating main if closed.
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
      signalPageChosen()
      set((state) => ({
        activeView: 'settings',
        // Why: preserve the originating view so Settings back returns there (e.g. in-progress draft), not always terminal.
        previousViewBeforeSettings:
          state.activeView === 'settings' ? state.previousViewBeforeSettings : state.activeView
      }))
    },
    closeSettingsPage: () =>
      set((state) => {
        const activeView = state.previousViewBeforeSettings
        const worktreeId = state.activeWorktreeId
        const tab = worktreeId && activeView === 'terminal' ? state.getActiveTab(worktreeId) : null
        if (!worktreeId || !tab || !isEditorTabContentType(tab.contentType)) {
          return { activeView }
        }
        // Terminals and chats take the keyboard back when they show again; an editor has to be asked.
        return {
          activeView,
          pendingEditorFocusRequest: {
            ...createEditorFocusRequest({
              fileId: tab.entityId,
              // A tab can show a file of another workspace.
              worktreeId:
                state.openFiles.find((file) => file.id === tab.entityId)?.worktreeId ?? worktreeId,
              viewStateId: tab.id
            }),
            // Settings' own focus goes with the page; what still has it, like the floating terminal, keeps it.
            focusedAtOpen: null
          }
        }
      }),
    settingsNavigationTarget: null,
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
