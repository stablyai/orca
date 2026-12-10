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
    setSettingsWindowMaximized: (maximized) => {
      writeSettingsWindowMaximized(maximized)
      set({ settingsWindowMaximized: maximized })
    },
    openSettingsPage: () => {
      if (get().settingsWindowOpen) {
        return
      }
      // Why: settings search is a transient filter; opening Settings shouldn't inherit hidden sections from last visit.
      get().setSettingsSearchQuery('')
      set((state) => ({
        settingsWindowOpen: true,
        // Why: legacy 'settings' views fold back to the page behind the window.
        ...(state.activeView === 'settings'
          ? { activeView: state.previousViewBeforeSettings }
          : { previousViewBeforeSettings: state.activeView })
      }))
    },
    closeSettingsPage: () => set({ settingsWindowOpen: false }),
    leaveSettingsWindow: () => {
      void leaveSettingsThen(
        () => get().settingsWindowOpen,
        () => set({ settingsWindowOpen: false })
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
