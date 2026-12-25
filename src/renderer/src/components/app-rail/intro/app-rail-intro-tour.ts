import { getContextualTour } from '../../../../../shared/feature-education/contextual-tours/contextual-tours'
import type { AppState } from '@/store/types'

export const APP_RAIL_TOUR_ID = 'app-rail'

function activeAppRailTourStepId(
  state: Pick<AppState, 'activeContextualTourId' | 'activeContextualTourStepIndex'>
): string | null {
  if (state.activeContextualTourId !== APP_RAIL_TOUR_ID) {
    return null
  }
  return getContextualTour(APP_RAIL_TOUR_ID).steps[state.activeContextualTourStepIndex]?.id ?? null
}

/** The intro tour's last step points at the rail's hide handle. */
export function selectAppRailHideTourStepActive(
  state: Pick<AppState, 'activeContextualTourId' | 'activeContextualTourStepIndex'>
): boolean {
  return activeAppRailTourStepId(state) === 'app-rail-hide'
}

/** Steps after the first talk about the rail itself, so the list goes back to workspaces. */
export function selectAppRailTourSidebarBody(
  state: Pick<AppState, 'activeContextualTourId' | 'activeContextualTourStepIndex'>
): AppState['sidebarBody'] | null {
  const stepId = activeAppRailTourStepId(state)
  return stepId === null ? null : stepId === 'app-rail-activity' ? 'agents' : 'workspaces'
}
