import type { UISlice, UISliceGet, UISliceSet } from './ui-slice-contract'
import { isSettingsNavigationTarget } from '../../../components/settings/navigation/settings-navigation-types'
import { leaveSettingsThen } from '../../../components/settings/page/settings-leave-guard'
import {
  readSettingsWindowMaximized,
  writeSettingsWindowMaximized
} from '../../../components/settings/window/settings-window-bounds'
import { isFloatingWorkspaceInSettings } from '../../../../../shared/settings/floating-workspace-cohort'

export function createUiSettingsActions(set: UISliceSet, get: UISliceGet): Partial<UISlice> {
  return {
    settingsWindowOpen: false,
    settingsWindowMaximized: readSettingsWindowMaximized(),
    // Open and maximized <=> activeView 'settings' (enforced by settings-window-view-policy).
    setSettingsWindowMaximized: (maximized) => {
      writeSettingsWindowMaximized(maximized)
      set((state): Partial<UISlice> => {
        if (!state.settingsWindowOpen || state.settingsWindowMaximized === maximized) {
          return { settingsWindowMaximized: maximized }
        }
        // Maximizing covers whatever view floating Settings sat over, so restoring returns there.
        return maximized
          ? {
              settingsWindowMaximized: true,
              previousViewBeforeSettings:
                state.activeView === 'settings'
                  ? state.previousViewBeforeSettings
                  : state.activeView,
              activeView: 'settings'
            }
          : { settingsWindowMaximized: false, activeView: state.previousViewBeforeSettings }
      })
    },
    openSettingsPage: () => {
      if (get().settingsWindowOpen) {
        return
      }
      // Why: settings search is a transient filter; opening Settings shouldn't inherit hidden sections from last visit.
      get().setSettingsSearchQuery('')
      set((state) => {
        // Why: preserve the originating view so leaving Settings returns there; a legacy 'settings' view keeps the last.
        const behind =
          state.activeView === 'settings' ? state.previousViewBeforeSettings : state.activeView
        return {
          settingsWindowOpen: true,
          previousViewBeforeSettings: behind,
          activeView: state.settingsWindowMaximized ? 'settings' : behind
        }
      })
    },
    closeSettingsPage: () =>
      set((state) => ({
        settingsWindowOpen: false,
        ...(state.activeView === 'settings' ? { activeView: state.previousViewBeforeSettings } : {})
      })),
    leaveSettingsWindow: () => {
      void leaveSettingsThen(
        () => get().settingsWindowOpen,
        () => get().closeSettingsPage()
      )
    },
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
        set({ settingsNavigationTarget: null })
        return
      }
      set({ settingsNavigationTarget: target })
    },
    clearSettingsTarget: () => set({ settingsNavigationTarget: null }),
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
