import { cleanupGate } from '../../../workspaces/removal/cleanup-gate'
import { lstat, mkdir, realpath, rmdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { wslDistroForCommand } from '#shared/file-access/wsl-paths'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { queryWslWorktreeAdmin } from '../../../workspaces/removal/local-worktree-filesystem'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { ArchivedCheckout, WorktreeMeta } from '#shared/worktree/meta-types'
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
import { probeLocalExactCommitRef } from '../../../git/worktrees/creation/worktree-base-ref-probe'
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
import { getWorktreeRemovalGitOptions } from '../../../workspaces/removal/worktree-removal-git-options'
import { resolveWorktreeRemovalRepoOwner } from '../../../workspaces/removal/worktree-removal-repo-owner'
import { resolveWorktreeRemovalRoute } from '../../../workspaces/removal/worktree-removal-execution-host-route'
import {
  captureAcceptedCheckoutGuard,
  readCheckoutMarkerIdentity,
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
  const gitOptions = getWorktreeRemovalGitOptions(store, repo, target.path)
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
  worktree: GitWorktreeInfo,
  recheck?: () => Promise<void>
): Promise<void> {
  const { hostId } = attempt
  const branch = normalizeLocalBranchRef(worktree.branch)
  if (!branch) {
    throw new Error('Only a workspace on a branch can be archived.')
  }
  const wasArchived = readWorktreeMetaForHost(store, worktreeId, hostId)?.isArchived === true
  const mark: ArchivedCheckout = {
    branch,
    archivedAt: Date.now(),
    ...(wasArchived ? { wasArchived } : {})
  }
  cleanupGate.commit(recheck, () => {
    attempt.mark = mark
    store.setWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId }), {
      isArchived: true,
      archivedCheckout: mark
    })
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

function sameArchive(
  current: WorktreeMeta | undefined,
  mark: ArchivedCheckout,
  instanceId?: string
): boolean {
  return (
    (instanceId === undefined || current?.instanceId === instanceId) &&
    current?.archivedCheckout?.archivedAt === mark.archivedAt &&
    current.archivedCheckout.branch === mark.branch
  )
}

// A listing may fail after a refusal or point at a replacement. Only unmark the accepted checkout.
export async function unmarkArchiveIfCheckoutRemains(
  store: RuntimeStore,
  target: RuntimeWorktreeRemovalTarget,
  attempt: ArchiveAttempt,
  options?: { recheck?: () => Promise<void> }
): Promise<void> {
  const { hostId, mark } = attempt
  if (!mark) {
    return
  }
  const owner = resolveWorktreeRemovalRepoOwner(store, target.repoId, hostId)
  if (owner.kind !== 'resolved') {
    return
  }
  const gitOptions = getWorktreeRemovalGitOptions(store, owner.repo, target.path)
  // The original folder and marker can survive after Git drops the registration.
  const registered = await listWorktreesStrict(owner.repo.path, gitOptions).catch(() => null)
  const atPath = registered
    ? registered.some((row) => areWorktreePathsEqual(row.path, target.path))
    : (
        await resolveLinkedWorktreeAdminDir(owner.repo.path, target.path, gitOptions).catch(
          () => null
        )
      )?.adminDir
  const checkoutRemains = async () => {
    const guard = await captureAcceptedCheckoutGuard(target.path, gitOptions, attempt)
    if (!attempt.root) {
      return guard.gitdir !== undefined
    }
    const root = await readCheckoutRootState(target.path, gitOptions)
    return root.kind === 'directory' && root.identity === attempt.root
  }
  // A single failed read must not strand the accepted checkout behind a vacancy requirement.
  const remains =
    atPath && (await checkoutRemains().catch(() => checkoutRemains().catch(() => false)))
  const current = readWorktreeMetaForHost(store, target.id, hostId)
  if (!sameArchive(current, mark, target.instanceId)) {
    return
  }
  try {
    cleanupGate.commit(options?.recheck, () =>
      store.setWorktreeMeta(
        hostWorktreeTarget({ id: target.id, hostId }),
        remains
          ? { isArchived: mark.wasArchived === true, archivedCheckout: undefined }
          : { archivedCheckout: { ...mark, restoreGuard: 'vacant' } }
      )
    )
    await flushArchiveChange(store).catch((error) => {
      console.warn('[archive] Failed to save rollback, retrying', error)
      return flushArchiveChange(store)
    })
  } catch (error) {
    console.error('[archive] Failed to roll back archive mark', error)
  }
}

const MOVE_ASIDE =
  'Move the folder aside. For a linked checkout, use git worktree move. If it holds the archived branch, switch to a new branch there before restoring.'

function unverifiedCheckout(path: string): Error {
  return new Error(`Orca could not verify the checkout at ${path}. ${MOVE_ASIDE}`)
}

const WSL_RESTORE_STAT = "LC_ALL=C TZ=UTC stat -c '%F#%d:%i:%w' --"

// Include birth time where available: a remove + add can reuse an inode.
async function restoreRootIdentity(
  path: string,
  wslDistro?: string,
  reserve = false
): Promise<string> {
  const distro = wslDistroForCommand(path, wslDistro)
  if (distro) {
    const entry = await queryWslWorktreeAdmin(distro, [dirname(path), path], (parent, target) => {
      const create = reserve ? `mkdir -p -- ${parent} && mkdir -- ${target} && ` : ''
      return `${create}${WSL_RESTORE_STAT} ${target}`
    })
    if (!entry.startsWith('directory#')) {
      throw unverifiedCheckout(path)
    }
    return entry
  }
  if (reserve) {
    await mkdir(dirname(path), { recursive: true })
    await mkdir(path)
  }
  const entry = await lstat(path, { bigint: true })
  if (!entry.isDirectory() || !entry.ino) {
    throw unverifiedCheckout(path)
  }
  return `${entry.dev}:${entry.ino}:${entry.birthtimeNs}`
}

// Device numbers can change across boots. Keep the device if the filesystem lacks birth time.
function persistedRootIdentity(root: string): string {
  return root.replace(/^(directory#)?[0-9]+:(?=[0-9]+:[1-9])/, '$1')
}

async function releaseEmptyRestoreRoot(
  path: string,
  root: string,
  wslDistro?: string
): Promise<void> {
  const distro = wslDistroForCommand(path, wslDistro)
  if (distro) {
    await queryWslWorktreeAdmin(
      distro,
      [path],
      (target) =>
        `current=$(${WSL_RESTORE_STAT} ${target}) && [ "$current" = ${quotePosixShell(root)} ] && rmdir -- ${target}`
    )
  } else if ((await restoreRootIdentity(path)) === root) {
    await rmdir(path)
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
  const hostId = getRepoExecutionHostId(repo)
  const meta = readWorktreeMetaForHost(store, worktreeId, hostId)
  const archive = meta?.archivedCheckout
  const guard = archive?.restoreGuard
  const assertCurrent = () => {
    if (
      !archive ||
      !sameArchive(readWorktreeMetaForHost(store, worktreeId, hostId), archive, meta?.instanceId)
    ) {
      throw new Error('The archived workspace has changed. Retry restoration.')
    }
  }
  const verify = async (root: string, gitdir?: string, resume = false) => {
    const current = await restoreRootIdentity(path, gitOptions.wslDistro)
    if (
      (resume
        ? persistedRootIdentity(current) !== persistedRootIdentity(root)
        : current !== root) ||
      (gitdir !== undefined && (await readCheckoutMarkerIdentity(path, gitOptions)) !== gitdir)
    ) {
      throw unverifiedCheckout(path)
    }
    assertCurrent()
  }
  const registered = await listWorktreesStrict(repo.path, gitOptions)
  const atPath = registered.find((worktree) => areWorktreePathsEqual(worktree.path, path))
  if (atPath) {
    if (await isLocalRuntimeWorktreePathMissing(atPath.path, gitOptions)) {
      // A moved checkout can still own the registration's index and detached HEAD.
      throw new Error(
        `Git still lists a checkout at ${path}. If you moved it, run git worktree repair in its new folder and switch to a new branch there if it holds the archived branch. If it was deleted and there is nothing to recover, run git worktree remove with that path from the main checkout. If locked, check why. Only if safe, run git worktree unlock with that path and retry removal. Then restore again.`
      )
    }
    if (atPath.prunable) {
      throw new Error(staleExistingWorktreeGuidance(atPath.path))
    }
    if (guard === 'vacant') {
      throw unverifiedCheckout(path)
    }
    if (guard) {
      await verify(guard.root, guard.gitdir, true)
    }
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
    const translate = (stdout: string) =>
      translateWorktreePath(stdout.replace(/\r?\n$/, ''), repo.path, gitOptions)
    const commonDir = resolveRevParsePath(repo.path, translate(owner.stdout))
    const gitDir = translate(location.stdout)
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
      throw new Error(`The checkout at ${path} is incomplete or changed. ${MOVE_ASIDE}`)
    }
    if (guard) {
      await verify(guard.root, guard.gitdir, true)
    }
    return materializeWorktreeContentPaths(repo, path, gitOptions, untimed)
  }
  const holder = registered.find((worktree) => normalizeLocalBranchRef(worktree.branch) === branch)
  if (holder) {
    throw new Error(`Branch "${branch}" is checked out at ${holder.path}. Free it to restore.`)
  }
  const local = await probeLocalExactCommitRef(repo.path, `refs/heads/${branch}`, gitOptions)
  if (local.status === 'unknown') {
    throw new Error(`Could not verify branch "${branch}".`)
  }
  if (local.status === 'absent') {
    throw new Error(`Branch "${branch}" no longer exists, so this workspace cannot be restored.`)
  }
  const sparse = meta?.sparseDirectories
  const add = (verifyCheckoutRoot?: () => Promise<void>) => {
    const addOptions = { ...gitOptions, checkoutExistingBranch: true, verifyCheckoutRoot }
    return sparse?.length
      ? addSparseWorktree(repo.path, path, branch, sparse, undefined, false, {
          ...addOptions,
          existingBranchHead: local.oid
        })
      : addWorktree(repo.path, path, branch, undefined, false, false, addOptions)
  }
  if (archive && (guard || sparse?.length)) {
    if ((await readCheckoutRootState(path, gitOptions)).kind !== 'absent') {
      throw unverifiedCheckout(path)
    }
    const save = async (restoreGuard: ArchivedCheckout['restoreGuard']) => {
      assertCurrent()
      if (guard !== restoreGuard) {
        store.setWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId }), {
          archivedCheckout: { ...archive, restoreGuard }
        })
      }
      await flushArchiveChange(store)
      assertCurrent()
    }
    // Never let a crash or a failed add turn an unverified path into a resumable checkout.
    await save('vacant')
    const root = await restoreRootIdentity(path, gitOptions.wslDistro, true).catch(
      async (error) => {
        if ((await readCheckoutRootState(path, gitOptions)).kind !== 'absent') {
          throw unverifiedCheckout(path)
        }
        throw error
      }
    )
    try {
      await add(() => verify(root))
    } catch (error) {
      // An early refusal can strand our reservation. Never remove a replacement or a populated checkout.
      await releaseEmptyRestoreRoot(path, root, gitOptions.wslDistro).catch(() => {})
      throw error
    }
    const gitdir = await readCheckoutMarkerIdentity(path, gitOptions)
    if (!gitdir) {
      throw unverifiedCheckout(path)
    }
    await verify(root)
    await save({ root, gitdir })
    await verify(root, gitdir)
  } else {
    await add()
  }
  runWorktreeChangeInvalidators(repo.id)
  return materializeWorktreeContentPaths(repo, path, gitOptions, untimed)
}

const untimed = { time: <T>(_phase: string, operation: () => Promise<T>) => operation() }
