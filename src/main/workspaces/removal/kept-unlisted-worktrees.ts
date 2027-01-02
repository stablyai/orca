import { posix } from 'node:path'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { Repo } from '#shared/repository/repo-types'
import { composeWorktreeId, getRepoIdFromWorktreeId } from '#shared/worktree/id'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import type { Store } from '../../persistence/loading-store/store'
import { persistedWorktreeIdsOfRepo } from '../../persistence/restoring-sessions/persisted-repo-workspace-keys'
import { unlistedWorktreesNeedProof, worktreesNotProvenRemoved } from './unlisted-worktree-proof'
import { forgetWorkspacesRemovedInOrca } from './workspaces-removed-in-orca'

type KnownWorktreeStore = Partial<
  Pick<Store, 'getWorkspaceSession' | 'getAllWorkspaceSessionPartitionIds'>
>
type LineageStore = Partial<
  Pick<
    Store,
    'getAllWorktreeLineage' | 'getAllWorkspaceLineage' | 'getAllCrossStoreWorkspaceLineage'
  >
>

// What the last listing published: a window can hold tabs for these that are not saved yet.
const publishedIdsByRepo = new Map<string, ReadonlySet<string>>()

/** Worktrees with tabs that this scan leaves out though nothing proves them removed. */
export async function keptUnlistedWorktreeIds(
  store: KnownWorktreeStore,
  repo: Repo,
  gitWorktrees: readonly GitWorktreeInfo[]
): Promise<string[]> {
  if (!unlistedWorktreesNeedProof(repo)) {
    return []
  }
  const listed = listedIds(repo, gitWorktrees)
  // A server has no window whose listing does this.
  forgetWorkspacesRemovedInOrca(LOCAL_EXECUTION_HOST_ID, listed)
  const kept = await worktreesNotProvenRemoved(
    repo,
    unlisted(
      [...persistedWorktreeIdsOfRepo(store, repo.id), ...(publishedIdsByRepo.get(repo.id) ?? [])],
      listed
    ),
    undefined,
    undefined,
    sameGitPrunablePaths(gitWorktrees)
  )
  publishedIdsByRepo.set(repo.id, new Set([...listed, ...kept]))
  return kept
}

/** The same for worktrees that saved parent/child links name. */
export async function keptUnlistedLineageIds(
  store: LineageStore,
  repo: Repo,
  gitWorktrees: readonly GitWorktreeInfo[]
): Promise<string[]> {
  if (!unlistedWorktreesNeedProof(repo)) {
    return []
  }
  const worktreeLineage = Object.entries(store.getAllWorktreeLineage?.() ?? {})
  const workspaceLineage = Object.entries(store.getAllWorkspaceLineage?.() ?? {})
  const workspaceKeys = [
    ...workspaceLineage.flatMap(([key, lineage]) => [key, lineage.parentWorkspaceKey]),
    ...Object.keys(store.getAllCrossStoreWorkspaceLineage?.() ?? {})
  ]
  const named = [
    ...worktreeLineage.flatMap(([id, lineage]) => [id, lineage.parentWorktreeId]),
    ...workspaceKeys.flatMap((key) => {
      const scope = parseWorkspaceKey(key)
      return scope?.type === 'worktree' ? [scope.worktreeId] : []
    })
  ]
  return worktreesNotProvenRemoved(
    repo,
    unlisted(
      named.filter((id) => getRepoIdFromWorktreeId(id) === repo.id),
      listedIds(repo, gitWorktrees)
    ),
    undefined,
    undefined,
    sameGitPrunablePaths(gitWorktrees)
  )
}

function sameGitPrunablePaths(
  gitWorktrees: readonly GitWorktreeInfo[]
): readonly string[] | undefined {
  if (process.platform === 'win32') {
    return undefined
  }
  const paths: string[] = []
  for (const worktree of gitWorktrees) {
    if (
      worktree.prunable &&
      !worktree.removalError &&
      !worktree.uncheckedInWslDistro &&
      posix.isAbsolute(worktree.path)
    ) {
      paths.push(worktree.path)
    }
  }
  return paths.length > 0 ? paths : undefined
}

function listedIds(repo: Repo, gitWorktrees: readonly GitWorktreeInfo[]): Set<string> {
  return new Set(
    gitWorktrees
      .filter((worktree) => !worktree.prunable || worktree.removalError || worktree.folderMissing)
      .map((worktree) => composeWorktreeId(repo.id, worktree.path))
  )
}

function unlisted(ids: readonly string[], listed: ReadonlySet<string>): string[] {
  return [...new Set(ids)].filter((id) => !listed.has(id))
}
