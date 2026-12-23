import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { routeAppViewToMainWindow } from '@/lib/workspace/ownership/route-app-view-to-main-window'
import type { UISlice, UISliceGet, UISliceSet } from './ui-slice-contract'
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
      set((state) => ({
        activeView: 'settings',
        // Why: preserve the originating view so Settings back returns there (e.g. in-progress draft), not always terminal.
        previousViewBeforeSettings:
          state.activeView === 'settings' ? state.previousViewBeforeSettings : state.activeView
      }))
    },
    closeSettingsPage: () =>
      set((state) => {
        return { activeView: state.previousViewBeforeSettings }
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
    remotePairPrefill: null,
    setRemotePairPrefill: (prefill) => set({ remotePairPrefill: prefill }),
    clearRemotePairPrefill: () => set({ remotePairPrefill: null }),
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
