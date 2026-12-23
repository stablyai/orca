import type { AppState } from '@/store/types'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'

type AppRailIntroAudienceState = Pick<
  AppState,
  | 'persistedUIReady'
  | 'appRailIntroSeen'
  | 'appRailIntroStage'
  | 'activeContextualTourId'
  | 'settings'
  | 'repos'
  | 'agentStatusByPaneKey'
  | 'worktreeCardsIntroChoice'
  | 'worktreeCardsMinimalDisplayIntroOpen'
  | 'folderWorkspaces'
>

/**
 * Existing profiles with the rail off that have run an agent (Activity means nothing before that). The saved "off"
 * cannot tell the rollout's default from a deliberate choice, so the one-time seen flag is what keeps it to once.
 */
export function isAppRailIntroAudience(state: AppRailIntroAudienceState): boolean {
  if (
    !state.persistedUIReady ||
    state.appRailIntroSeen ||
    state.appRailIntroStage !== null ||
    state.activeContextualTourId !== null ||
    state.settings?.experimentalAppRail !== false
  ) {
    return false
  }
  // The worktree card intro shares the left edge; let it finish first.
  if (state.worktreeCardsIntroChoice !== null || state.worktreeCardsMinimalDisplayIntroOpen) {
    return false
  }
  const hasProjects = state.repos.length > 0 || selectFolderWorkspaces(state).length > 0
  const hasRunAgent =
    state.agentStatusByPaneKey.size > 0 ||
    state.settings.telemetry?.protectedMilestones?.firstAgentInteractionDay !== undefined
  return hasProjects && hasRunAgent
}
