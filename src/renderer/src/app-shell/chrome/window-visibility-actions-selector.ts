import type { AppState } from '../../store/types'

export type WindowVisibilityActions = Pick<
  AppState,
  | 'refreshAllGitHub'
  | 'reportVisibleGitHubPRRefreshCandidates'
  | 'bumpGitHubPRVisibleRefreshGeneration'
>
