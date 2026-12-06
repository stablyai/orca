import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import {
  CheckoutIdentityRefusal,
  REGISTRATION_ONLY_REMOVAL_REFUSAL
} from '../../../shared/worktree/removal/removal'

export type WorktreeRemovalRepoSource = {
  getRepos: () => readonly Repo[]
  getRepo: (repoId: string) => Repo | undefined
}

export type WorktreeRemovalRepoOwner =
  | { kind: 'resolved'; repo: Repo }
  | { kind: 'ambiguous' }
  | { kind: 'missing' }

/** Legacy callers may omit hostId only when the repo has one unambiguous owner. */
export function resolveWorktreeRemovalRepoOwner(
  store: WorktreeRemovalRepoSource,
  repoId: string,
  hostId?: ExecutionHostId
): WorktreeRemovalRepoOwner {
  const matches = store
    .getRepos()
    .filter((repo) => repo.id === repoId && (!hostId || getRepoExecutionHostId(repo) === hostId))
  if (matches.length === 1 && matches[0]) {
    return { kind: 'resolved', repo: matches[0] }
  }
  if (matches.length > 1) {
    return { kind: 'ambiguous' }
  }
  const legacyMatch = store.getRepo(repoId)
  return legacyMatch && (!hostId || getRepoExecutionHostId(legacyMatch) === hostId)
    ? { kind: 'resolved', repo: legacyMatch }
    : { kind: 'missing' }
}

/** Conservatively preserve process state for any other host's repo copy, even if no same-ID worktree is known. */
export function hasWorktreeRemovalRepoOwnerOnOtherHost(
  store: Pick<WorktreeRemovalRepoSource, 'getRepos'>,
  repoId: string,
  hostId: ExecutionHostId
): boolean {
  return store
    .getRepos()
    .some((repo) => repo.id === repoId && getRepoExecutionHostId(repo) !== hostId)
}

export function resolveWorktreeRemovalMetadata(
  store: Pick<WorktreeRemovalRepoSource, 'getRepos'> & {
    getWorktreeMeta: (worktreeId: string) => WorktreeMeta | undefined
    getWorktreeMetaForHost?: (
      worktreeId: string,
      executionHostId: ExecutionHostId
    ) => WorktreeMeta | undefined
  },
  repoId: string,
  worktreeId: string,
  hostId: ExecutionHostId
): WorktreeMeta | undefined {
  if (store.getWorktreeMetaForHost) {
    return store.getWorktreeMetaForHost(worktreeId, hostId)
  }
  const meta = store.getWorktreeMeta(worktreeId)
  if (!meta) {
    return undefined
  }
  const repoOwnerCount = store.getRepos().filter((repo) => repo.id === repoId).length
  if (repoOwnerCount <= 1) {
    return meta
  }
  return meta.hostId === hostId ? meta : undefined
}

export function registrationRemovalMetadata(
  store: Parameters<typeof resolveWorktreeRemovalMetadata>[0],
  target: { repoId: string; id: string },
  hostId: ExecutionHostId,
  registrationOnly = false
): {
  removedMeta: WorktreeMeta | undefined
  assertCanRemoveRegistration: (() => void) | undefined
} {
  const readMetadata = () => resolveWorktreeRemovalMetadata(store, target.repoId, target.id, hostId)
  const assertCanRemoveRegistration = registrationOnly
    ? () => {
        if ((readMetadata()?.taskFolderMembers?.length ?? 0) > 0) {
          throw new CheckoutIdentityRefusal(REGISTRATION_ONLY_REMOVAL_REFUSAL)
        }
      }
    : undefined
  assertCanRemoveRegistration?.()
  return { removedMeta: readMetadata(), assertCanRemoveRegistration }
}
