import { useAppStore } from '@/store/index'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { TaskSourceId } from '../../../../../../shared/work-items/task-providers'

/** Spends an entry into GitHub, or into a source the page hides and so shows GitHub instead. */
export function spendGitHubLandingEntry(
  visibleTaskSources: readonly TaskSourceId[] | undefined,
  fallbackProviders: readonly TaskSourceId[] = []
) {
  const sources = Array.isArray(visibleTaskSources) ? visibleTaskSources : fallbackProviders
  return useAppStore.getState().consumeTaskOpenAct('github', sources)
}

/** Prefers repos claimed by the GitHub source handler when mixed selections include other forges. */
export function resolveGitHubTargetRepos(
  selectedRepos: readonly Repo[],
  sourceConsumedRepos?: readonly Repo[]
): readonly Repo[] {
  return Array.isArray(sourceConsumedRepos) && sourceConsumedRepos.length > 0
    ? sourceConsumedRepos
    : selectedRepos
}

/**
 * A Refresh or Retry, or the user opening, searching or picking a one-repo list, may start its
 * stopped WSL distro. The intent is the query and the user's picks, so a re-run from background
 * state (a host probe, a resolved source context, a repo changed elsewhere) is no user act (E9).
 */
export function taskPageGitHubLandingWake(
  model: {
    selectedRepos: readonly Repo[]
    settledLandingIntentRef: { current: string | null }
  },
  query: string,
  userRefresh: boolean,
  openedSource: TaskSourceId | null
): { intent: string; wake: { wakeWslDistro?: true } } {
  const { selectedRepos } = model
  const intent = JSON.stringify([query, useAppStore.getState().taskRepoPickNonce])
  // An entry the user made opens the list; a launch restore or a source flap shows it as it stands.
  if (model.settledLandingIntentRef.current === null && openedSource !== 'github') {
    model.settledLandingIntentRef.current = intent
  }
  const userAct = userRefresh || model.settledLandingIntentRef.current !== intent
  return {
    intent,
    wake: userRefresh || (userAct && selectedRepos.length === 1) ? { wakeWslDistro: true } : {}
  }
}
