import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { hasWorktreeAtRiskLocalFiles } from '../../../../shared/worktree/removal/at-risk-local-files'
import { readWorktreeAtRiskLocalFiles } from '../../../git/worktrees/removal/worktree-at-risk-local-files'
import { loadEffectiveWorkspaceHooks } from '../../../workspace-hooks/load-effective-workspace-hooks'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { listWorktreesStrict } from '../../../git/worktrees/catalog/worktree-listing'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'
import { addWorktree } from '../../../git/worktrees/creation/worktree-add'
import { addSparseWorktree } from '../../../git/worktrees/creation/worktree-sparse-add'
import {
  localBranchExists,
  removeMissingWorktreeRegistration
} from '../../../git/worktrees/removal/worktree-removal'
import { staleExistingWorktreeGuidance } from '../../../workspaces/removal/local-worktree-removal-recovery'
import {
  gitExecOptions,
  normalizeLocalBranchRef
} from '../../../git/worktrees/worktree-operation-options'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { runWorktreeChangeInvalidators } from '../../../ipc/worktrees/listing/worktree-change-invalidators'
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import {
  getLocalProjectWorktreeGitOptions,
  type LocalProjectWorktreeGitOptions
} from '../../../workspaces/execution-host/project-runtime-git-options'
import { resolveWorktreeRemovalRepoOwner } from '../../../workspaces/removal/worktree-removal-repo-owner'
import { resolveWorktreeRemovalRoute } from '../../../workspaces/removal/worktree-removal-execution-host-route'
import { readCheckoutMarkerState } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { findPendingWorktreeRemovalConflict } from '../../../workspaces/removal/worktree-removal-table'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  isLocalRuntimeWorktreePathMissing,
  runtimePathExists
} from '../catalog/runtime-worktree-filesystem'
import type {
  RemoveManagedWorktreeOptions,
  RuntimeWorktreeRemovalTarget
} from '../catalog/runtime-worktree-selection'
import { materializeWorktreeContentPaths } from '../creation/runtime-local-worktree-materialization'

/** Archive only a live, linked Git checkout on a branch; anything else has nothing to restore. */
export async function resolveArchivableCheckout(
  store: RuntimeStore,
  target: RuntimeWorktreeRemovalTarget,
  requiredHostId: ExecutionHostId | undefined
): Promise<{ hostId: ExecutionHostId; repo: Repo; gitOptions: LocalProjectWorktreeGitOptions }> {
  const owner = resolveWorktreeRemovalRepoOwner(store, target.repoId, requiredHostId)
  if (owner.kind !== 'resolved' || isFolderRepo(owner.repo)) {
    throw new Error('Only a Git worktree in a tracked project can be archived.')
  }
  const repo = owner.repo
  // The owning host archives; a client never deletes another host's checkout.
  resolveWorktreeRemovalRoute(getRepoExecutionHostId(repo))
  if (findPendingWorktreeRemovalConflict(repo.path, { worktreePath: target.path })) {
    throw new Error('This workspace is already being deleted.')
  }
  const gitOptions = getLocalProjectWorktreeGitOptions(store, repo)
  const registered = (await listWorktreesStrict(repo.path, gitOptions)).find((worktree) =>
    areWorktreePathsEqual(worktree.path, target.path)
  )
  if (
    !registered ||
    registered.isMainWorktree ||
    !(await runtimePathExists(target.path)) ||
    (await readCheckoutMarkerState(registered.path, gitOptions)).kind !== 'file'
  ) {
    throw new Error('Only a linked Git worktree that is still on disk can be archived.')
  }
  if (!normalizeLocalBranchRef(registered.branch)) {
    throw new Error('Only a workspace on a branch can be archived.')
  }
  return { hostId: getRepoExecutionHostId(repo), repo, gitOptions }
}

export async function assertLocalBranchSafeToArchive(
  repo: Repo,
  path: string,
  gitOptions: LocalProjectWorktreeGitOptions,
  expected: { ref: string; head: string }
): Promise<void> {
  if (
    (await loadEffectiveWorkspaceHooks(repo))?.scripts.archive ||
    (await loadEffectiveWorkspaceHooks(repo, path))?.scripts.archive
  ) {
    throw new Error('An archive script was configured after the cleanup check.')
  }
  const files = await readWorktreeAtRiskLocalFiles({
    worktreePath: path,
    mainCheckoutPath: repo.path,
    gitOptions
  })
  if (hasWorktreeAtRiskLocalFiles(files)) {
    throw new Error('The workspace has ignored local files that must be kept.')
  }
  const opts = gitExecOptions(path, { ...gitOptions, timeout: 10_000 })
  const { stdout: ref } = await gitExecFileAsync(['symbolic-ref', 'HEAD'], opts)
  const { stdout: head } = await gitExecFileAsync(['rev-parse', '--verify', expected.ref], opts)
  if (ref.trim() !== expected.ref || head.trim() !== expected.head) {
    throw new Error('The local branch changed after the cleanup check.')
  }
}

// Written and flushed before Git deletes anything, so a crash mid-delete still finds the row archived.
export async function markWorktreeCheckoutArchived(
  store: RuntimeStore,
  worktreeId: string,
  hostId: ExecutionHostId,
  worktree: GitWorktreeInfo,
  expectedHead?: string
): Promise<void> {
  const branch = normalizeLocalBranchRef(worktree.branch)
  if (!branch) {
    throw new Error('Only a workspace on a branch can be archived.')
  }
  const wasArchived = readWorktreeMetaForHost(store, worktreeId, hostId)?.isArchived === true
  store.setWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId }), {
    isArchived: true,
    archivedCheckout: {
      branch,
      archivedAt: Date.now(),
      ...(expectedHead ? { head: expectedHead } : {}),
      ...(wasArchived ? { wasArchived } : {})
    }
  })
  await (store.flushPendingOrThrowAsync
    ? store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
    : store.flushOrThrow?.())
}

/** Archive marks the row before Git deletes; a plain delete drops a leftover mark so its row is purged. */
export function archiveMarkStep(
  options: Pick<RemoveManagedWorktreeOptions, 'archive'>,
  store: RuntimeStore,
  worktreeId: string,
  hostId: ExecutionHostId
): (worktree: GitWorktreeInfo) => Promise<void> {
  return (
    options.archive?.markArchived ??
    (async () => {
      if (readWorktreeMetaForHost(store, worktreeId, hostId)?.archivedCheckout) {
        store.setWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId }), {
          archivedCheckout: undefined
        })
      }
    })
  )
}

// A refusal or failure while Git still lists the checkout leaves an ordinary, visible workspace.
export async function unmarkArchiveIfCheckoutRemains(
  store: RuntimeStore,
  target: RuntimeWorktreeRemovalTarget,
  hostId: ExecutionHostId,
  options?: { checkoutKnownPresent?: boolean }
): Promise<void> {
  const mark = readWorktreeMetaForHost(store, target.id, hostId)?.archivedCheckout
  if (!mark) {
    return
  }
  if (options?.checkoutKnownPresent) {
    store.setWorktreeMeta(hostWorktreeTarget({ id: target.id, hostId }), {
      isArchived: mark.wasArchived === true,
      archivedCheckout: undefined
    })
    return
  }
  const owner = resolveWorktreeRemovalRepoOwner(store, target.repoId, hostId)
  if (owner.kind !== 'resolved') {
    return
  }
  const registered = await listWorktreesStrict(
    owner.repo.path,
    getLocalProjectWorktreeGitOptions(store, owner.repo)
  ).catch(() => null)
  if (registered?.some((worktree) => areWorktreePathsEqual(worktree.path, target.path))) {
    store.setWorktreeMeta(hostWorktreeTarget({ id: target.id, hostId }), {
      isArchived: mark.wasArchived === true,
      archivedCheckout: undefined
    })
  }
}

/** Recreate the checkout, or finish one a crash left registered on its branch; content paths are idempotent. */
export async function recreateArchivedCheckout(
  store: RuntimeStore,
  repo: Repo,
  worktreeId: string,
  path: string,
  branch: string,
  expectedHead?: string
): Promise<{ includeCopyWarning?: string }> {
  const gitOptions = getLocalProjectWorktreeGitOptions(store, repo)
  if (expectedHead) {
    const { stdout } = await gitExecFileAsync(
      ['rev-parse', '--verify', `refs/heads/${branch}`],
      gitExecOptions(repo.path, gitOptions)
    )
    if (stdout.trim() !== expectedHead) {
      throw new Error(
        'The saved branch moved after archive. Create a workspace from the recorded commit.'
      )
    }
  }
  const finishRestore = async () => {
    const result = await materializeWorktreeContentPaths(repo, path, gitOptions, untimed)
    if (expectedHead) {
      const { stdout } = await gitExecFileAsync(
        ['rev-parse', '--verify', 'HEAD'],
        gitExecOptions(path, gitOptions)
      )
      if (stdout.trim() !== expectedHead) {
        throw new Error(
          'The restored checkout differs from the recorded commit. The archive was kept.'
        )
      }
    }
    return result
  }
  let registered = await listWorktreesStrict(repo.path, gitOptions)
  let atPath = registered.find((worktree) => areWorktreePathsEqual(worktree.path, path))
  if (atPath) {
    if (await isLocalRuntimeWorktreePathMissing(atPath.path, gitOptions)) {
      // A registration whose folder is gone would block `worktree add`; unregister only this path.
      await removeMissingWorktreeRegistration(repo.path, atPath.path, gitOptions)
      registered = await listWorktreesStrict(repo.path, gitOptions)
      atPath = registered.find((worktree) => areWorktreePathsEqual(worktree.path, path))
    } else if (atPath.prunable) {
      throw new Error(staleExistingWorktreeGuidance(atPath.path))
    }
  }
  if (atPath) {
    if (normalizeLocalBranchRef(atPath.branch) !== branch) {
      throw new Error(`Another checkout is already at ${path}.`)
    }
    // Archive only took clean checkouts; anything else is a restore cut short before Git checked out.
    const { stdout } = await gitExecFileAsync(
      ['status', '--porcelain', '--untracked-files=normal', '--no-renames'],
      gitExecOptions(path, gitOptions)
    )
    if (stdout.trim()) {
      throw new Error(
        `The checkout at ${path} is incomplete or changed. Move it away and restore again.`
      )
    }
    return finishRestore()
  }
  const holder = registered.find((worktree) => normalizeLocalBranchRef(worktree.branch) === branch)
  if (holder) {
    throw new Error(`Branch "${branch}" is checked out at ${holder.path}. Free it to restore.`)
  }
  if (!(await localBranchExists(repo.path, branch, gitOptions))) {
    throw new Error(`Branch "${branch}" no longer exists, so this workspace cannot be restored.`)
  }
  const sparse = readWorktreeMetaForHost(
    store,
    worktreeId,
    getRepoExecutionHostId(repo)
  )?.sparseDirectories
  const addOptions = { ...gitOptions, checkoutExistingBranch: true }
  await (sparse?.length
    ? addSparseWorktree(repo.path, path, branch, sparse, undefined, false, addOptions)
    : addWorktree(repo.path, path, branch, undefined, false, false, addOptions))
  runWorktreeChangeInvalidators(repo.id)
  return finishRestore()
}

const untimed = { time: <T>(_phase: string, operation: () => Promise<T>) => operation() }
