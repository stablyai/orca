import type { UISlice } from '@/store/slices/ui/ui-slice-contract'
import type { AppState } from '@/store/types'
import {
  selectActivityInboxEnabled,
  selectSidebarShowingAgents
} from '@/lib/activity-center-enabled'
import { selectWorkspaceListOpen } from './app-rail-layout'

// Why one numeric selector: the rail re-reads it on every store write, and a primitive bit set replaces the separate
// Workspaces-active and list-body selectors without allocating, so Activity adds no selector to the rail.
const WORKSPACES_ACTIVE = 1
const ACTIVITY_ACTIVE = 2
const LIST_SHOWS_ACTIVITY = 4
const ACTIVITY_INBOX = 8

export function selectRailListState(
  state: Pick<UISlice, 'activeView' | 'sidebarBody' | 'appRailIntroStage'> &
    Pick<AppState, 'settings'>
): number {
  const showsActivity = selectSidebarShowingAgents(state)
  // Activity is a rail item only with the experimental Activity Center and app rail on.
  const inbox = selectActivityInboxEnabled(state)
  let bits = (showsActivity ? LIST_SHOWS_ACTIVITY : 0) | (inbox ? ACTIVITY_INBOX : 0)
  if (state.activeView === 'terminal') {
    bits |= showsActivity ? (inbox ? ACTIVITY_ACTIVE : 0) : WORKSPACES_ACTIVE
  }
  return bits
}

export type RailListState = {
  workspacesActive: boolean
  activityActive: boolean
  listShowsWorkspaces: boolean
  /** The rail shows Activity (app rail and Activity Center on). */
  activityInbox: boolean
}

export function decodeRailListState(bits: number): RailListState {
  return {
    workspacesActive: (bits & WORKSPACES_ACTIVE) !== 0,
    activityActive: (bits & ACTIVITY_ACTIVE) !== 0,
    listShowsWorkspaces: (bits & LIST_SHOWS_ACTIVITY) === 0,
    activityInbox: (bits & ACTIVITY_INBOX) !== 0
  }
}

/**
 * Whether the rail shows Reveal current: the Workspaces list is in front. Store-side twin of the rail's
 * `workspacesActive && listVisible` (Workspaces is the terminal view, where the shell always shows the list column).
 */
export function selectRevealCurrentShown(
  state: Parameters<typeof selectRailListState>[0] & Parameters<typeof selectWorkspaceListOpen>[0]
): boolean {
  return (selectRailListState(state) & WORKSPACES_ACTIVE) !== 0 && selectWorkspaceListOpen(state)
}
