import type { Repo } from '../../../../../shared/repository/repo-types'
import type { BranchTipChecks } from '../../../../../shared/github/checks/check-types'
import { callRuntimeRpc } from '../../../runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '../../index'
import {
  getGitHubSourceTarget,
  getGitHubWorkItemRequestContext
} from '../work-items/work-item-routing'

/** Read a branch tip's checks on the repo's owner host, for a branch with no pull request. */
export function readBranchTipChecks(
  repo: Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'>,
  branch: string,
  options: { noCache?: boolean; wakeWslDistro?: boolean } = {}
): Promise<BranchTipChecks> {
  const state = useAppStore.getState()
  const { target } = getGitHubWorkItemRequestContext(
    state,
    getGitHubSourceTarget(state, repo),
    repo.id,
    repo.path
  )
  const noCache = Boolean(options.noCache)
  return target.kind === 'environment'
    ? callRuntimeRpc<BranchTipChecks>(
        { kind: 'environment', environmentId: target.environmentId },
        'github.branchTipChecks',
        { repo: target.runtimeRepoId, branch, noCache },
        { timeoutMs: 30_000 }
      )
    : window.api.gh.branchTipChecks({
        repoPath: repo.path,
        repoId: repo.id,
        branch,
        noCache,
        ...(options.wakeWslDistro ? { wakeWslDistro: true } : {})
      })
}
