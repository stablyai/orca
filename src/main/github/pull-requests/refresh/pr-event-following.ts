import type {
  GitHubPRRefreshCandidate,
  PRRefreshOutcome
} from '../../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { getPRAutoRefreshCadence } from '../../../../shared/source-control/hosted-review/review-refresh-policy'
import { ghRepoExecOptions, githubRepoContext } from '../../repositories/github-repository-identity'
import { prEventListener } from './pr-event-listener'
import { refreshKey } from './pr-refresh-candidate-policy'
import type { PRRefreshVisibility } from './pr-refresh-visibility'

function isGitHubDotCom(url: string): boolean {
  return URL.parse(url)?.hostname === 'github.com'
}

/** Follows the selected open PR's events, and stops once it is deselected, closed or slowed by the user. */
export class PREventFollowing {
  constructor(private readonly visibility: PRRefreshVisibility) {}

  private selected(key: string): boolean {
    return this.visibility.hasDemand(key, (shown) => shown.isSelected === true)
  }

  stopUnselected(): void {
    const key = prEventListener.key
    if (key !== null && (!this.selected(key) || getPRAutoRefreshCadence() !== 'default')) {
      prEventListener.stop()
    }
  }

  observe(candidate: GitHubPRRefreshCandidate, outcome: PRRefreshOutcome): void {
    const key = refreshKey(candidate)
    this.stopUnselected()
    if (outcome.kind === 'upstream-error') {
      return
    }
    const pr = outcome.kind === 'found' ? outcome.pr : null
    if (pr?.state !== 'open' && pr?.state !== 'draft') {
      if (prEventListener.key === key) {
        prEventListener.stop()
      }
      return
    }
    if (
      (prEventListener.key !== null && prEventListener.key !== key) ||
      getPRAutoRefreshCadence() !== 'default' ||
      !this.selected(key) ||
      !isGitHubDotCom(pr.url) ||
      // Each WSL gh holds one of the distro's few process slots.
      candidate.localGitOptions?.wslDistro ||
      isWslUncPath(candidate.repoPath)
    ) {
      return
    }
    prEventListener.follow({
      key,
      url: pr.url,
      options: ghRepoExecOptions(
        githubRepoContext(candidate.repoPath, candidate.connectionId, candidate.localGitOptions)
      )
    })
  }
}
