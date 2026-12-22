import { selectBotsEnabled } from '@/lib/bots-enabled'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import type { AppState } from '@/store/types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  BOTS_GROUP_KEY,
  BOT_GROUPS_GROUP_KEY
} from '../../../../shared/sidebar-list/sections/group-keys'

export const SIDEBAR_SECTIONS_ID = 'sidebar-sections'

export function sidebarSectionVisibility(settings: GlobalSettings | null, botsEnabled: boolean) {
  const bots = botsEnabled && settings?.showBotsSection !== false
  const botGroups = botsEnabled && settings?.showBotGroupsSection !== false
  const threads = settings?.showThreadsSection === true
  // Projects stays available if a feature is disabled or blocked by team policy.
  const projects = settings?.showProjectsSection !== false || (!bots && !botGroups && !threads)
  return { projects, bots, botGroups, threads }
}

export function selectProjectsListed(
  state: Pick<AppState, 'settings' | 'orcaProfileAuthStatus'>
): boolean {
  return (
    isSecondaryAppWindow() ||
    sidebarSectionVisibility(state.settings, selectBotsEnabled(state)).projects
  )
}

/** Whether bot workspaces are listed under Bots; when not, Projects lists them. Popped-out windows ignore section choices. */
export function selectBotsListed(
  state: Pick<AppState, 'settings' | 'orcaProfileAuthStatus'>
): boolean {
  const enabled = selectBotsEnabled(state)
  return isSecondaryAppWindow() ? enabled : sidebarSectionVisibility(state.settings, enabled).bots
}

/** Whether bot groups are listed under Bot Groups. Popped-out windows ignore section choices. */
export function selectBotGroupsListed(
  state: Pick<AppState, 'settings' | 'orcaProfileAuthStatus'>
): boolean {
  const enabled = selectBotsEnabled(state)
  return isSecondaryAppWindow()
    ? enabled
    : sidebarSectionVisibility(state.settings, enabled).botGroups
}

/** Whether every currently visible bot/bot-group section is collapsed, allowing Threads to fill the sidebar. */
export function areVisibleBotSectionsFolded(
  collapsedGroups: ReadonlySet<string>,
  { botsShown, botGroupsShown }: { botsShown: boolean; botGroupsShown: boolean }
): boolean {
  return (
    (!botsShown || collapsedGroups.has(BOTS_GROUP_KEY)) &&
    (!botGroupsShown || collapsedGroups.has(BOT_GROUPS_GROUP_KEY))
  )
}
