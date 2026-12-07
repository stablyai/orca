import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'
import { findPerforceProjectRow } from '@/lib/perforce-project-row'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../shared/repository/repo-types'
import { copyOwnStreamParent } from '../../../../shared/perforce/workspace-copy/workspace-copy-stream-choice'
import {
  getPerforceCopyName,
  isPerforceCopyWorktreeIdForRepo
} from '../../../../shared/worktree/perforce-copy-worktree'
import type { Worktree } from '../../../../shared/worktree/types'

export type PerforceCopyDeleteTarget = {
  /** The Perforce folder project the copy belongs to, and the host that owns it. */
  repoId: string
  hostId: ExecutionHostId
  sourcePath: string
  copyName: string
}

function copyTargetForRepo(
  repo: Repo | null | undefined,
  worktree: Pick<Worktree, 'id' | 'path'>
): PerforceCopyDeleteTarget | null {
  if (!repo || !isFolderRepo(repo) || !isPerforceCopyWorktreeIdForRepo(repo, worktree.id)) {
    return null
  }
  const copyName = getPerforceCopyName(worktree.path, repo.path)
  return copyName
    ? { repoId: repo.id, hostId: getRepoExecutionHostId(repo), sourcePath: repo.path, copyName }
    : null
}

/** The delete-confirmation target when `worktree` is a Perforce copy of a folder project, else null. */
export function getPerforceCopyDeleteTarget(
  state: { repos: readonly Repo[] },
  worktree: Pick<Worktree, 'id' | 'repoId' | 'path' | 'hostId'>
): PerforceCopyDeleteTarget | null {
  // Why the copy's host: a row without one is this computer's, never the focused host's.
  const hostId = worktree.hostId ?? LOCAL_EXECUTION_HOST_ID
  return copyTargetForRepo(findPerforceProjectRow(state.repos, worktree.repoId, hostId), worktree)
}

export type PerforceCopyUpTarget = PerforceCopyDeleteTarget & { stream: string; parent: string }

/** The copy-up target when `worktree` is a Perforce copy on a stream of its own, else null. */
export function getPerforceCopyUpTarget(
  repos: readonly Repo[],
  worktree: Pick<Worktree, 'id' | 'repoId' | 'path' | 'hostId' | 'perforceStream'>
): PerforceCopyUpTarget | null {
  // Why the copy's host: a same-id project on another host would aim the copy-up at the wrong machine.
  const hostId = worktree.hostId ?? LOCAL_EXECUTION_HOST_ID
  const copy = copyTargetForRepo(
    repos.find((repo) => repoMatchesHostIdentity(repo, worktree.repoId, hostId)),
    worktree
  )
  const stream = worktree.perforceStream
  const parent = copy && stream ? copyOwnStreamParent(stream, copy.copyName) : null
  return copy && stream && parent ? { ...copy, stream, parent } : null
}
