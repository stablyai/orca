import type { AppState } from '../../types'
import {
  showsWorkspaceCreateControl,
  windowUsesUnifiedSidebar
} from '@/lib/sidebar-section-visibility'
import { windowSupportsWorkspaceHeader } from '@/lib/workspace/ownership/window-ownership-client'
import type { FeatureInteractionId } from '../../../../../shared/feature-education/interactions/feature-interaction-catalog'
import { getContextualTour } from '../../../../../shared/feature-education/contextual-tours/contextual-tours'
import { isPausedActionTour } from './contextual-tour-start-gates'
import {
  getNextVisibleContextualTourStepIndex,
  hasContextualTourTarget
} from '@/lib/contextual-tours/contextual-tour-gate'

export function isWorkspaceCreationTip(
  state: Pick<AppState, 'activeContextualTourId' | 'activeContextualTourStepIndex'>
): boolean {
  const { activeContextualTourId: id, activeContextualTourStepIndex: index } = state
  const step = id && getContextualTour(id).steps[index]
  return step?.id === 'agent-sessions-parallel'
}

export function getContextualTourProgressionForFeatureInteraction(
  state: AppState,
  id: FeatureInteractionId
):
  | 'advance'
  | 'complete'
  | 'reveal-sidebar-and-advance'
  | 'advance-to-next-step'
  | 'reveal-sidebar'
  | null {
  // Only the classic workspace header has a tip after the split.
  const hasParallelTip =
    (id === 'terminal-pane-split' || id === 'tab-splits') &&
    !windowUsesUnifiedSidebar(state.settings?.experimentalUnifiedSidebar) &&
    showsWorkspaceCreateControl(state, windowSupportsWorkspaceHeader())
  if (
    state.activeContextualTourId !== 'workspace-agent-sessions' &&
    id === 'terminal-pane-split' &&
    hasParallelTip &&
    !state.sidebarOpen &&
    state.contextualToursStartedThisSession.includes('workspace-agent-sessions') &&
    isPausedActionTour(state, 'workspace-agent-sessions')
  ) {
    // A split that finishes while its tip is paused (no tour, or another one, showing) still opens
    // the sidebar the next tip points at.
    return 'reveal-sidebar'
  }
  if (!state.activeContextualTourId) {
    return null
  }
  const tour = getContextualTour(state.activeContextualTourId)
  const step = tour.steps[state.activeContextualTourStepIndex]
  if (step?.advanceOnFeatureInteraction !== id) {
    return null
  }
  if (!hasParallelTip && tour.id === 'workspace-agent-sessions') {
    return 'complete'
  }
  const nextStepIndex = getNextVisibleContextualTourStepIndex({
    tour,
    currentStepIndex: state.activeContextualTourStepIndex,
    targetExists: hasContextualTourTarget
  })
  if (nextStepIndex !== null) {
    return 'advance'
  }
  if (
    state.activeContextualTourId === 'workspace-agent-sessions' &&
    (step.id === 'agent-sessions-split' || step.id === 'agent-sessions-split-chat') &&
    !state.sidebarOpen
  ) {
    return 'reveal-sidebar-and-advance'
  }
  // Completing here would mark the tour seen and drop a next tip whose target isn't measurable yet.
  return state.activeContextualTourStepIndex + 1 < tour.steps.length
    ? 'advance-to-next-step'
    : 'complete'
}
