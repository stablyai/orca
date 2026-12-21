import { useAppStore } from '@/store/index'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { TaskProvider } from '../../../../../../shared/work-items/task-providers'

/** Spends an entry into GitHub, or into a source the page hides and so shows GitHub instead. */
export function spendGitHubLandingEntry(visibleTaskProviders: readonly TaskProvider[]) {
  return useAppStore.getState().consumeTaskOpenAct('github', visibleTaskProviders)
}

/**
 * A Refresh or Retry, or the user opening or searching a one-repo list, may start its stopped WSL distro.
 * The intent is the query and each repo's identity, so a re-run from background state (a host
 * probe, a resolved source context) is no user act (E9).
 */
export function taskPageGitHubLandingWake(
  model: {
    selectedRepos: readonly Repo[]
    settledLandingIntentRef: { current: string | null }
  },
  query: string,
  userRefresh: boolean,
  openedSource: TaskProvider | null
): { intent: string; wake: { wakeWslDistro?: true } } {
  const { selectedRepos } = model
  const intent = JSON.stringify([
    query,
    selectedRepos.map((repo) => [repo.id, getRepoExecutionHostId(repo), repo.path])
  ])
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
