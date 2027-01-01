import { isRepoOnCatalogHost } from '#shared/execution-host/execution-host'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { WORKSPACE_GIT_MISSING_HINT } from '#shared/terminal/pty/lifecycle/terminal-spawn-error-copy'
import { getRepoMainWorktreeId, worktreeIdsEqual } from '#shared/worktree/id'
import { isMissingGitBinaryError } from '../../../git/command-runner/process-capture/exec-error'
import { peekWorktreeCatalog } from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { runtimePathsEqual } from '../../workspaces/catalog/runtime-worktree-path-identity'
import { resolveWorktreeScanRuntime } from '../../workspaces/catalog/runtime-worktree-scan-cache'
import {
  isWorkspaceSelectorNotFound,
  WORKSPACE_SELECTOR_NOT_FOUND
} from '../../workspaces/catalog/workspace-selector-candidates'

/** Only a registered root can tie a missing row to a scan without guessing from unrelated repos. */
export function explainTerminalWorkspaceMiss(
  store: RuntimeStore | null,
  selector: string,
  error: unknown
): never {
  if (!store || !isWorkspaceSelectorNotFound(error)) {
    throw error
  }
  const matches = store
    .getRepos()
    .filter((repo) =>
      selector.startsWith('id:')
        ? worktreeIdsEqual(getRepoMainWorktreeId(repo), selector.slice(3))
        : selector.startsWith('path:') && runtimePathsEqual(repo.path, selector.slice(5))
    )
  const [repo] = matches
  if (
    matches.length !== 1 ||
    isFolderRepo(repo) ||
    !isRepoOnCatalogHost(repo) ||
    // The Git runner skips missing-cwd rewriting for UNC roots, so spawn ENOENT there is ambiguous.
    /^[\\/]{2}/.test(repo.path)
  ) {
    throw error
  }
  const { runtimeKey } = resolveWorktreeScanRuntime(store, repo)
  const failure = peekWorktreeCatalog(repo, runtimeKey, 'failure')
  const outcome = failure?.observation.outcome
  if (!failure?.current || outcome?.kind !== 'failed' || !isMissingGitBinaryError(outcome.error)) {
    throw error
  }
  throw Object.assign(new Error(WORKSPACE_GIT_MISSING_HINT, { cause: outcome.error }), {
    code: WORKSPACE_SELECTOR_NOT_FOUND
  })
}
