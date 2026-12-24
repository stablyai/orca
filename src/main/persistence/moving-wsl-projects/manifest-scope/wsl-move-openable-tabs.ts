/**
 * The saved tabs a user can still reach. A hidden worktree, or one of a project that is now a plain
 * folder, keeps its tabs but isn't listed: nobody could close them, so they must not hold a move.
 */
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  composeWorktreeId,
  repoCatalogCoversWorktree,
  splitWorktreeIdForFilesystem
} from '../../../../shared/worktree/id'
import { isLegacyRepoForExternalWorktreeVisibility } from '../../../../shared/worktree/visibility/external-worktree-visibility'
import {
  areRuntimePathsEqual,
  buildKnownOrcaWorkspaceLayouts,
  classifyWorktreeOwnership
} from '../../../../shared/worktree/visibility/ownership'
import {
  createWorktreeVisibilitySourceMatcher,
  resolveCustomWorktreeVisibilitySources
} from '../../../../shared/worktree/visibility/visibility-sources'
import { resolveConfiguredWorktreeBasePaths } from '../../../../shared/worktree/paths/configured-worktree-base-path'
import { shouldShowWorktree } from '../../../../shared/worktree/visibility/worktree-visibility-resolution'
import type { Store } from '../../loading-store/store'
import { getPersistedWorktreeOwnerId } from '../../restoring-sessions/session-worktree-ownership'
import type { WslMoveSessionTabs } from './wsl-move-outside-workspaces'

type TabStore = Pick<Store, 'getRepos' | 'getSettings' | 'getWorktreeMeta' | 'getWorkspaceSession'>

export function wslMoveOpenableTabs(store: TabStore): WslMoveSessionTabs {
  const session = store.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID)
  const repos = new Map(
    store
      .getRepos()
      .filter((repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID)
      .map((repo) => [repo.id, repo])
  )
  const answers = new Map<string, boolean>()
  const openable = (key: string): boolean => {
    let answer = answers.get(key)
    if (answer === undefined) {
      const worktreeId = getPersistedWorktreeOwnerId(key)
      const parsed = worktreeId ? splitWorktreeIdForFilesystem(worktreeId) : null
      const repo = parsed ? repos.get(parsed.repoId) : undefined
      answer = !repo || !parsed || isListed(store, repo, parsed.worktreePath)
      answers.set(key, answer)
    }
    return answer
  }
  const only = <T>(rows: Record<string, T> | undefined): Record<string, T> =>
    Object.fromEntries(Object.entries(rows ?? {}).filter(([key]) => openable(key)))
  return {
    unifiedTabs: only(session.unifiedTabs),
    tabsByWorktree: only(session.tabsByWorktree),
    openFilesByWorktree: only(session.openFilesByWorktree),
    browserTabsByWorktree: only(session.browserTabsByWorktree)
  }
}

/** The rule the project's worktree listing applies, for a path it would list. */
function isListed(store: TabStore, repo: Repo, path: string): boolean {
  const worktreeId = composeWorktreeId(repo.id, path)
  if (!repoCatalogCoversWorktree(repo, worktreeId)) {
    return false
  }
  const settings = store.getSettings()
  const visibilitySource = createWorktreeVisibilitySourceMatcher(
    [repo.path, path],
    resolveCustomWorktreeVisibilitySources(repo, settings.worktreeVisibilityDefaults),
    resolveConfiguredWorktreeBasePaths(repo)
  )(path)
  const isSelectedCheckout = areRuntimePathsEqual(path, repo.path)
  return shouldShowWorktree({
    worktree: { path },
    ownership: classifyWorktreeOwnership({
      repo,
      worktree: { path, isMainWorktree: isSelectedCheckout },
      meta: store.getWorktreeMeta(worktreeId),
      settings,
      knownOrcaLayouts: buildKnownOrcaWorkspaceLayouts(settings, repo),
      visibilitySource
    }),
    repo,
    isLegacyRepoForVisibility: isLegacyRepoForExternalWorktreeVisibility(repo),
    isSelectedCheckout,
    visibilityDefaults: settings.worktreeVisibilityDefaults,
    importedExternalWorktreePaths: repo.importedExternalWorktreePaths,
    visibilitySource
  })
}
