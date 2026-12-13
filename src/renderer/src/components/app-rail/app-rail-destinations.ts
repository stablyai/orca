import type { AppState } from '@/store/types'
import { useAppStore } from '@/store/index'
import {
  shouldShowArtifactsButton,
  shouldShowAutomationsButton,
  shouldShowMobileButton,
  shouldShowSkillsButton
} from '@/components/sidebar/chrome/SidebarNav'
import { leaveSettingsThen } from '@/components/settings/page/settings-leave-guard'
import { isPluginPanelTabKey } from '../../../../shared/plugins/frames/plugin-tab-key'
import { navigateFromRail } from './app-rail-navigation'
import { shouldShowPluginsRailPage } from './plugins-rail-page-visibility'
import { APP_RAIL_DESTINATION_IDS, type AppRailDestinationId } from './app-rail-layout'

export { APP_RAIL_DESTINATION_IDS, type AppRailDestinationId } from './app-rail-layout'

// The same visibility preferences the list rows read.
const DESTINATION_VISIBLE: Record<
  AppRailDestinationId,
  (settings: AppState['settings']) => boolean
> = {
  tasks: (settings) => settings?.showTasksButton !== false,
  automations: shouldShowAutomationsButton,
  artifacts: shouldShowArtifactsButton,
  skills: shouldShowSkillsButton,
  plugins: shouldShowPluginsRailPage,
  mobile: shouldShowMobileButton
}

// The settings Settings' "Show … button" switches write, so Customize persists through the same path.
const DESTINATION_SETTING: Record<
  AppRailDestinationId,
  | 'showTasksButton'
  | 'showAutomationsButton'
  | 'showArtifactsButton'
  | 'showSkillsButton'
  | 'showPluginsButton'
  | 'showMobileButton'
> = {
  tasks: 'showTasksButton',
  automations: 'showAutomationsButton',
  artifacts: 'showArtifactsButton',
  skills: 'showSkillsButton',
  plugins: 'showPluginsButton',
  mobile: 'showMobileButton'
}

/** Show or hide a rail page. Like Settings' switch, hiding the current page leaves it open; only the button goes. */
export function setRailDestinationShown(id: AppRailDestinationId, shown: boolean): void {
  void useAppStore.getState().updateSettings({ [DESTINATION_SETTING[id]]: shown })
}

const DESTINATION_OPEN: Record<AppRailDestinationId, (state: AppState) => void> = {
  tasks: (state) => state.openTaskPage(),
  automations: (state) => state.openAutomationsPage(),
  artifacts: (state) => state.openArtifactsPage(),
  skills: (state) => state.openSkillsPage(),
  plugins: (state) => state.openPluginsPage(),
  mobile: (state) => state.openMobilePage()
}

function isRailDestinationId(value: string): value is AppRailDestinationId {
  return APP_RAIL_DESTINATION_IDS.some((id) => id === value)
}

/** Shown destinations in rail order, joined into one string so the subscription compares a primitive. */
export const selectShownRailDestinationsKey = (s: Pick<AppState, 'settings'>): string =>
  APP_RAIL_DESTINATION_IDS.filter((id) => DESTINATION_VISIBLE[id](s.settings)).join(',')

export function shownRailDestinationsFromKey(key: string): AppRailDestinationId[] {
  const shown = key.split(',')
  return APP_RAIL_DESTINATION_IDS.filter((id) => shown.includes(id))
}

export const selectCurrentRailDestination = (s: AppState): AppRailDestinationId | null =>
  isRailDestinationId(s.activeView) ? s.activeView : null

/** The plugin page on screen, by its panel tab key (a plugin page's route is that key). */
export const selectCurrentPluginRailPage = (s: Pick<AppState, 'activeView'>): string | null =>
  isPluginPanelTabKey(s.activeView) ? s.activeView : null

/** Plugin pages the person hid from the rail, joined into one string so the subscription compares a primitive. */
export const selectHiddenPluginRailPagesKey = (s: Pick<AppState, 'settings'>): string =>
  (s.settings?.hiddenPluginRailPages ?? []).join(',')

/** Everything in settings that decides which pages the rail shows. */
export const selectShownRailPagesSettingsKey = (s: Pick<AppState, 'settings'>): string =>
  // The plugin switch too: turning plugins off takes every plugin page off the rail.
  `${selectShownRailDestinationsKey(s)}|${selectHiddenPluginRailPagesKey(s)}|${s.settings?.pluginSystemEnabled === true}`

/** Show or hide a plugin page's rail button. Like a built-in page, hiding the current page leaves it open. */
export function setPluginRailPageShown(tabKey: string, shown: boolean): void {
  const hidden = useAppStore.getState().settings?.hiddenPluginRailPages ?? []
  const rest = hidden.filter((key) => key !== tabKey)
  void useAppStore
    .getState()
    .updateSettings({ hiddenPluginRailPages: shown ? rest : [...rest, tabKey] })
}

/**
 * Open a rail destination. From Settings this runs only after its discard check approves, and Settings closes first so
 * the destination's own Close returns to the view before Settings rather than into Settings. An already-current
 * destination is left as it is: re-opening would reset its page state.
 */
export function activateRailDestination(id: AppRailDestinationId): void {
  navigateFromRail(() => {
    if (useAppStore.getState().activeView === 'settings') {
      useAppStore.getState().closeSettingsPage()
    }
    const state = useAppStore.getState()
    if (state.activeView === id) {
      return
    }
    DESTINATION_OPEN[id](state)
  })
}

/**
 * Open a plugin page once Settings' discard check approves, as for a built-in destination; the current page is left
 * as it is. False when the person kept Settings open (or a confirmation was already showing). Aborting `expiry`
 * withdraws an unanswered question, so the page cannot open after the caller gave up.
 */
export async function openPluginRailPage(
  tabKey: `plugin:${string}`,
  expiry?: AbortSignal
): Promise<boolean> {
  await leaveSettingsThen(
    () => useAppStore.getState().activeView === 'settings',
    () => {
      if (useAppStore.getState().activeView === 'settings') {
        useAppStore.getState().closeSettingsPage()
      }
      // The route is the panel's qualified key, so Back/Forward and a restart can name the page.
      useAppStore.getState().openPluginPage(tabKey)
    },
    expiry
  )
  return useAppStore.getState().activeView === tabKey
}

export function activatePluginRailPage(tabKey: `plugin:${string}`): void {
  void openPluginRailPage(tabKey)
}
