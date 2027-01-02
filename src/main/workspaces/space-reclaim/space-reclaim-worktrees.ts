import { stat } from 'node:fs/promises'
import { basename } from 'node:path'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { Repo } from '#shared/repository/repo-types'
import { isFolderRepo } from '#shared/repository/repo-kind'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import {
  classifySpaceReclaimWorktree,
  spaceReclaimIdleDays
} from '#shared/workspace-disk-space/space-reclaim-classify'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { listWorktrees } from '../../git/worktrees/catalog/worktree-scan-cache'
import { composeWorktreeId } from '#shared/worktree/id'
import { probeSpaceReclaimGit } from './space-reclaim-git-probe'
import { measureLocalFolderBytes } from './space-reclaim-folder-size'
import type { SpaceReclaimPlan } from './space-reclaim-plan'

const WORKTREE_PROBE_CONCURRENCY = 3

export type SpaceReclaimStore = Pick<
  RuntimeStore,
  'getRepos' | 'getFolderWorkspaces' | 'getSettings' | 'getWorktreeMeta' | 'getWorktreeMetaForHost'
>

export type SpaceReclaimWorktreeScan = {
  plans: SpaceReclaimPlan[]
  /** Every checkout git lists for Orca's projects, kept out of the stray-folder pass. */
  knownPaths: string[]
}

async function folderChangedAt(path: string): Promise<number> {
  const info = await stat(path).catch(() => null)
  return info?.mtimeMs ?? 0
}

function localGitRepos(store: SpaceReclaimStore): Repo[] {
  return store
    .getRepos()
    .filter(
      (repo) => !isFolderRepo(repo) && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
    )
}

async function scanRepo(
  store: SpaceReclaimStore,
  repo: Repo,
  idleDays: number,
  now: number,
  signal?: AbortSignal
): Promise<SpaceReclaimWorktreeScan> {
  const listed = await listWorktrees(repo.path, { signal }).catch(() => null)
  if (!listed) {
    return { plans: [], knownPaths: [repo.path] }
  }
  const knownPaths = [repo.path, ...listed.map((worktree) => worktree.path)]
  const linked = listed.filter((worktree) => !worktree.isMainWorktree && !worktree.prunable)
  const plans = await mapWithConcurrency(linked, WORKTREE_PROBE_CONCURRENCY, async (worktree) => {
    const worktreeId = composeWorktreeId(repo.id, worktree.path)
    const meta =
      store.getWorktreeMetaForHost?.(worktreeId, LOCAL_EXECUTION_HOST_ID) ??
      store.getWorktreeMeta(worktreeId)
    const managed = meta !== undefined
    const lastActivityAt = meta?.lastActivityAt || (await folderChangedAt(worktree.path))
    const quick = classifySpaceReclaimWorktree({
      managed,
      isMainWorktree: false,
      git: { dirty: false, unpushedCommits: 0 },
      lastActivityAt,
      now,
      idleDays
    })
    // Orca's worktrees in use lately are never listed, so they need no git or disk reads.
    if (!quick) {
      return null
    }
    const git = await probeSpaceReclaimGit(worktree.path, signal)
    const verdict = classifySpaceReclaimWorktree({
      managed,
      isMainWorktree: false,
      git,
      lastActivityAt,
      now,
      idleDays
    })
    if (!verdict) {
      return null
    }
    const plan: SpaceReclaimPlan = {
      candidate: {
        id: `worktree:${worktree.path}`,
        ...verdict,
        path: worktree.path,
        displayName: meta?.displayName || basename(worktree.path),
        sizeBytes: await measureLocalFolderBytes(worktree.path, signal),
        idleDays: lastActivityAt > 0 ? spaceReclaimIdleDays(lastActivityAt, now) : null,
        ...(managed ? { worktreeId } : {}),
        repoDisplayName: repo.displayName,
        ...(worktree.branch ? { branch: worktree.branch.replace(/^refs\/heads\//, '') } : {})
      },
      removal:
        verdict.action === 'remove-unmanaged'
          ? { kind: 'git-worktree', worktreePath: worktree.path, gitCwd: repo.path }
          : { kind: 'none' }
    }
    return plan
  })
  return { plans: plans.filter((plan): plan is SpaceReclaimPlan => plan !== null), knownPaths }
}

/** Linked worktrees of Orca's local projects that are idle, not Orca's, or hold unsaved work. */
export async function scanSpaceReclaimWorktrees(
  store: SpaceReclaimStore,
  idleDays: number,
  now: number,
  signal?: AbortSignal
): Promise<SpaceReclaimWorktreeScan> {
  const results = await mapWithConcurrency(localGitRepos(store), 2, (repo) =>
    scanRepo(store, repo, idleDays, now, signal)
  )
  return {
    plans: results.flatMap((result) => result.plans),
    // Every project and workspace Orca lists, folders and other hosts' paths included, is never a stray.
    knownPaths: [
      ...store.getRepos().map((repo) => repo.path),
      ...store
        .getFolderWorkspaces()
        .flatMap((workspace) => [
          workspace.folderPath,
          ...(workspace.taskFolderExtraRoots ?? []),
          ...(workspace.taskFolderMembers ?? []).map((member) => member.checkoutPath)
        ]),
      ...results.flatMap((result) => result.knownPaths)
    ]
  }
}
