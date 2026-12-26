import { realpath } from 'node:fs/promises'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { ArchivedCheckout } from '#shared/worktree/meta-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { readCheckedOutBranchRef } from '../../../git/worktrees/catalog/worktree-list-reader'
import { listWorktreesStrict } from '../../../git/worktrees/catalog/worktree-listing'
import {
  areWorktreePathsEqual,
  resolveRevParsePath,
  translateWorktreePath
} from '../../../git/worktrees/catalog/worktree-path-comparison'
import { resolveLinkedWorktreeAdminDir } from '../../../git/worktrees/removal/missing-worktree-registration-removal'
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
import { runWorktreeChangeInvalidators } from '../../../workspaces/catalog/worktree-change-invalidators'
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { resolveWorktreeRemovalRepoOwner } from '../../../workspaces/removal/worktree-removal-repo-owner'
import { resolveWorktreeRemovalRoute } from '../../../workspaces/removal/worktree-removal-execution-host-route'
import {
  captureAcceptedCheckoutGuard,
  readCheckoutRootState
} from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { findPendingWorktreeRemovalConflict } from '../../../workspaces/removal/worktree-removal-table'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { isLocalRuntimeWorktreePathMissing } from '../catalog/runtime-worktree-filesystem'
import type {
  RemoveManagedWorktreeOptions,
  RuntimeWorktreeRemovalTarget
} from '../catalog/runtime-worktree-selection'
import { materializeWorktreeContentPaths } from '../../../workspaces/creation/worktree-content-paths'

type ArchiveAttempt = {
  hostId: ExecutionHostId
  gitdir: string
  root?: string
  mark?: ArchivedCheckout
}

/** Archive only a live, linked Git checkout on a branch; anything else has nothing to restore. */
export async function resolveArchivableCheckout(
  store: RuntimeStore,
  target: RuntimeWorktreeRemovalTarget,
  requiredHostId: ExecutionHostId | undefined
): Promise<ArchiveAttempt> {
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
  const root =
    registered && !registered.isMainWorktree
      ? await readCheckoutRootState(target.path, gitOptions)
      : undefined
  const guard =
    root?.kind === 'directory'
      ? await captureAcceptedCheckoutGuard(target.path, gitOptions, target.checkoutGuard)
      : undefined
  if (!registered || root?.kind !== 'directory' || !guard?.gitdir) {
    throw new Error('Only a linked Git worktree that is still on disk can be archived.')
  }
  if (!normalizeLocalBranchRef(registered.branch)) {
    throw new Error('Only a workspace on a branch can be archived.')
  }
  return { hostId: getRepoExecutionHostId(repo), gitdir: guard.gitdir, root: root.identity }
}

// Written and flushed before Git deletes anything, so a crash mid-delete still finds the row archived.
export async function markWorktreeCheckoutArchived(
  store: RuntimeStore,
  worktreeId: string,
  attempt: ArchiveAttempt,
  worktree: GitWorktreeInfo
): Promise<void> {
  const { hostId } = attempt
  const branch = normalizeLocalBranchRef(worktree.branch)
  if (!branch) {
    throw new Error('Only a workspace on a branch can be archived.')
  }
  const wasArchived = readWorktreeMetaForHost(store, worktreeId, hostId)?.isArchived === true
  attempt.mark = { branch, archivedAt: Date.now(), ...(wasArchived ? { wasArchived } : {}) }
  store.setWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId }), {
    isArchived: true,
    archivedCheckout: attempt.mark
  })
  await flushArchiveChange(store)
}

async function flushArchiveChange(store: RuntimeStore): Promise<void> {
  await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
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

// A listing may fail after a refusal or point at a replacement. Only unmark the accepted checkout.
export async function unmarkArchiveIfCheckoutRemains(
  store: RuntimeStore,
  target: RuntimeWorktreeRemovalTarget,
  attempt: ArchiveAttempt
): Promise<void> {
  const { hostId, mark } = attempt
  if (!mark) {
    return
  }
  const owner = resolveWorktreeRemovalRepoOwner(store, target.repoId, hostId)
  if (owner.kind !== 'resolved') {
    return
  }
  const gitOptions = getLocalProjectWorktreeGitOptions(store, owner.repo)
  // The original folder and marker can survive after Git drops the registration.
  const registered = await listWorktreesStrict(owner.repo.path, gitOptions).catch(() => null)
  if (registered) {
    if (!registered.some((row) => areWorktreePathsEqual(row.path, target.path))) {
      return
    }
  } else {
    const link = await resolveLinkedWorktreeAdminDir(
      owner.repo.path,
      target.path,
      gitOptions
    ).catch(() => null)
    if (!link?.adminDir) {
      return
    }
  }
  const guard = await captureAcceptedCheckoutGuard(target.path, gitOptions, attempt).catch(
    () => null
  )
  if (!guard || (!guard.gitdir && !attempt.root)) {
    return
  }
  if (attempt.root) {
    const root = await readCheckoutRootState(target.path, gitOptions).catch(() => null)
    if (root?.kind !== 'directory' || root.identity !== attempt.root) {
      return
    }
  }
  const current = readWorktreeMetaForHost(store, target.id, hostId)
  if (
    (target.instanceId !== undefined && current?.instanceId !== target.instanceId) ||
    current?.archivedCheckout?.archivedAt !== mark.archivedAt ||
    current.archivedCheckout.branch !== mark.branch
  ) {
    return
  }
  try {
    store.setWorktreeMeta(hostWorktreeTarget({ id: target.id, hostId }), {
      isArchived: mark.wasArchived === true,
      archivedCheckout: undefined
    })
    await flushArchiveChange(store).catch((error) => {
      console.warn('[archive] Failed to save rollback, retrying', error)
      return flushArchiveChange(store)
    })
  } catch (error) {
    console.error('[archive] Failed to roll back archive mark', error)
  }
}

/** Recreate the checkout, or finish one a crash left registered on its branch; content paths are idempotent. */
export async function recreateArchivedCheckout(
  store: RuntimeStore,
  repo: Repo,
  worktreeId: string,
  path: string,
  branch: string
): Promise<{ includeCopyWarning?: string }> {
  const gitOptions = getLocalProjectWorktreeGitOptions(store, repo)
  let registered = await listWorktreesStrict(repo.path, gitOptions)
  let atPath = registered.find((worktree) => areWorktreePathsEqual(worktree.path, path))
  if (atPath && normalizeLocalBranchRef(atPath.branch) === branch) {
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
    // A stale registration can name a clean checkout from another repository.
    if (
      normalizeLocalBranchRef(atPath.branch) !== branch ||
      (await readCheckoutRootState(path, gitOptions)).kind !== 'directory'
    ) {
      throw new Error(`Another checkout is already at ${path}.`)
    }
    const [owner, location, currentRef] = await Promise.all([
      gitExecFileAsync(['rev-parse', '--git-common-dir'], gitExecOptions(repo.path, gitOptions)),
      gitExecFileAsync(['rev-parse', '--absolute-git-dir'], gitExecOptions(path, gitOptions)),
      readCheckedOutBranchRef(path, gitOptions)
    ])
    const commonDir = resolveRevParsePath(
      repo.path,
      translateWorktreePath(owner.stdout.replace(/\r?\n$/, ''), repo.path, gitOptions)
    )
    const gitDir = translateWorktreePath(
      location.stdout.replace(/\r?\n$/, ''),
      repo.path,
      gitOptions
    )
    const { adminDir } = await resolveLinkedWorktreeAdminDir(commonDir, path, gitOptions)
    if (
      !adminDir ||
      currentRef !== atPath.branch ||
      !areWorktreePathsEqual(await realpath(gitDir), adminDir)
    ) {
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
    return materializeWorktreeContentPaths(repo, path, gitOptions, untimed)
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
  return materializeWorktreeContentPaths(repo, path, gitOptions, untimed)
}

const untimed = { time: <T>(_phase: string, operation: () => Promise<T>) => operation() }
