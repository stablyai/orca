import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'

/**
 * A Refresh or Retry, or opening or searching a one-repo list, may start its stopped WSL distro.
 * The intent is the query and each repo's identity, so a re-run from background state (a host
 * probe, a resolved source context) is no user act (E9).
 */
export function taskPageGitHubLandingWake(
  model: {
    selectedRepos: readonly Repo[]
    settledLandingIntentRef: { current: string | null }
  },
  query: string,
  userRefresh: boolean
): { intent: string; wake: { wakeWslDistro?: true } } {
  const { selectedRepos } = model
  const intent = JSON.stringify([
    query,
    selectedRepos.map((repo) => [repo.id, getRepoExecutionHostId(repo), repo.path])
  ])
  const userAct = userRefresh || model.settledLandingIntentRef.current !== intent
  return {
    intent,
    wake: userRefresh || (userAct && selectedRepos.length === 1) ? { wakeWslDistro: true } : {}
  }
}
