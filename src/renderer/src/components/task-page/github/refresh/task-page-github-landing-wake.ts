import { useAppStore } from '@/store/index'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { DesktopTaskProvider } from '../../../../../../shared/work-items/task-providers'

/** Spends an entry into GitHub, or into a source the page hides and so shows GitHub instead. */
export function spendGitHubLandingEntry(visibleTaskProviders: readonly DesktopTaskProvider[]) {
  return useAppStore.getState().consumeTaskOpenAct('github', visibleTaskProviders)
}

/**
 * A Refresh or Retry, or the user opening, searching or picking a one-repo list, may start its
 * stopped WSL distro. The intent is the query and the user's picks, so a re-run from background
 * state (a host probe, a resolved source context, a repo changed elsewhere) is no user act.
 */
export function taskPageGitHubLandingWake(
  {
    selectedRepos,
    settledLandingIntentRef
  }: {
    selectedRepos: readonly Repo[]
    settledLandingIntentRef: { current: string | null }
  },
  query: string,
  userRefresh: boolean,
  openedSource: DesktopTaskProvider | null
): { intent: string; wake: { wakeWslDistro?: true } } {
  const intent = JSON.stringify([query, useAppStore.getState().taskRepoPickNonce])
  // An entry the user made opens the list; a launch restore or a source flap shows it as it stands.
  if (settledLandingIntentRef.current === null && openedSource !== 'github') {
    settledLandingIntentRef.current = intent
  }
  const userAct = userRefresh || settledLandingIntentRef.current !== intent
  return {
    intent,
    wake: userRefresh || (userAct && selectedRepos.length === 1) ? { wakeWslDistro: true } : {}
  }
}
