import fs from 'node:fs/promises'
import path from 'node:path'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import type { TaskFolderMemberCheckout } from '../../shared/project/task-folder/task-folder-types'
import { readWorktreeMetaForHost } from '../persistence/host-qualified-worktree-meta'
import {
  maybeMaterializePlainFolderTaskFolder,
  persistWithTaskFolderRollback,
  resolvePlainFolderTaskRootPath
} from '../runtime/workspaces/task-folder/plain-folder-task-folder-plan'
import {
  assertStoredWorktreeCompanionsClean,
  cleanupCompanionMembersForWorktree,
  cleanupStoredWorktreeCompanions,
  materializeCompanionMembersForWorktree,
  resolveProjectPrimaryMembersForWorktree
} from '../runtime/workspaces/task-folder/project-worktree-companion-members'
import { removeSymlinkOrJunction } from '../runtime/workspaces/task-folder/task-folder-symlink'

type TaskFolderArgs = Parameters<typeof maybeMaterializePlainFolderTaskFolder>[0]
type MaterializedTaskFolder = Awaited<ReturnType<typeof maybeMaterializePlainFolderTaskFolder>>
type CompanionStore = Parameters<typeof cleanupStoredWorktreeCompanions>[0] & object

/** A copy a workspace create just made: its workspace folder, and a way to remove it again. */
export type PerforceCopyAnchor = {
  worktreePath: string
  discard: () => Promise<unknown>
  /** Runs once the workspace is recorded: a copy's folder is an authorized root only from then. */
  recorded?: () => void
}

/**
 * The folder create's TaskFolder. Without a copy it is upstream's plain-folder one. With a copy, the
 * copy is the workspace's new checkout, so companions are laid out against it as upstream's Git
 * create lays them against its new worktree; a failure removes the copy, as Git removes its worktree.
 */
export async function materializeFolderTaskFolder(
  copy: PerforceCopyAnchor | null | undefined,
  args: TaskFolderArgs
): Promise<MaterializedTaskFolder | null> {
  if (!copy) {
    return maybeMaterializePlainFolderTaskFolder(args)
  }
  try {
    return await materializeCopyCompanions(copy.worktreePath, args)
  } catch (error) {
    await copy.discard().catch(() => undefined)
    throw error
  }
}

async function materializeCopyCompanions(
  worktreePath: string,
  args: TaskFolderArgs
): Promise<MaterializedTaskFolder | null> {
  // Why local only: upstream lays out companions only for workspaces on this computer.
  if (getRepoExecutionHostId(args.repo) !== LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  const plan = resolveProjectPrimaryMembersForWorktree(args.store, args.repo)
  if (!plan) {
    return null
  }
  const { taskRootPath, branchName } = await resolvePlainFolderTaskRootPath(args)
  // Why a link: upstream's anchor checkout sits in the TaskFolder root where terminals start, and a
  // copy's folder cannot move there.
  const anchorLink = path.join(taskRootPath, plan.anchor.segment)
  try {
    await fs.symlink(worktreePath, anchorLink, process.platform === 'win32' ? 'junction' : 'dir')
    const { staleBaseWarning, ...companions } = await materializeCompanionMembersForWorktree({
      plan,
      taskRootPath,
      anchorCheckoutPath: worktreePath,
      branchName,
      memberBaseBranches: args.memberBaseBranches
    })
    // Why: upstream's folder create reads the TaskFolder's notice as `warning`.
    return { ...companions, ...(staleBaseWarning ? { warning: staleBaseWarning } : {}) }
  } catch (error) {
    await removeSymlinkOrJunction(anchorLink).catch(() => undefined)
    await fs.rmdir(taskRootPath).catch(() => undefined)
    throw error
  }
}

/** Persists the folder workspace; a failure rolls back like upstream's Git create, copy included. */
export async function persistFolderWorkspace<T>(
  copy: PerforceCopyAnchor | null | undefined,
  taskFolder: MaterializedTaskFolder | null,
  persist: () => T
): Promise<T> {
  if (!copy) {
    return persistWithTaskFolderRollback(taskFolder, persist)
  }
  try {
    const persisted = persist()
    copy.recorded?.()
    return persisted
  } catch (error) {
    await copy.discard().catch(() => undefined)
    if (taskFolder) {
      await cleanupCompanionMembersForWorktree({
        taskFolderRoot: taskFolder.taskFolderRoot,
        members: taskFolder.members,
        anchorCheckoutPath: copy.worktreePath,
        force: true,
        forceBranchDelete: true,
        deleteBranch: true
      }).catch(() => undefined)
      await removeAnchorLink(taskFolder.taskFolderRoot, taskFolder.members, copy.worktreePath)
    }
    throw error
  }
}

/** Upstream removes the TaskFolder root only when empty; the copy's link is ours to remove first. */
async function removeAnchorLink(
  taskFolderRoot: string,
  members: readonly TaskFolderMemberCheckout[],
  worktreePath: string
): Promise<void> {
  const anchor = members.find(
    (member) => path.resolve(member.checkoutPath) === path.resolve(worktreePath)
  )
  if (!anchor?.relativePath || anchor.relativePath.includes('..')) {
    return
  }
  const link = path.join(taskFolderRoot, anchor.relativePath)
  if ((await fs.lstat(link).catch(() => null))?.isSymbolicLink()) {
    await removeSymlinkOrJunction(link).catch(() => undefined)
  }
  await fs.rmdir(taskFolderRoot).catch(() => undefined)
}

/** Refuses removing a copy whose companions hold uncommitted work, as upstream refuses for Git. */
export async function assertCopyCompanionsClean(
  store: CompanionStore,
  worktreeId: string,
  worktreePath: string,
  hostId: ExecutionHostId
): Promise<void> {
  await assertStoredWorktreeCompanionsClean(store, worktreeId, worktreePath, false, hostId)
}

/** After the copy is gone: removes its companions and TaskFolder root, as upstream does after Git. */
export async function cleanupCopyCompanions(
  store: CompanionStore,
  worktreeId: string,
  worktreePath: string,
  hostId: ExecutionHostId
): Promise<void> {
  const meta = readWorktreeMetaForHost(store, worktreeId, hostId)
  if (!meta?.taskFolderRoot || !meta.taskFolderMembers) {
    return
  }
  await cleanupStoredWorktreeCompanions(store, worktreeId, worktreePath, {
    deleteBranch: meta.preserveBranchOnDelete !== true,
    hostId
  })
  await removeAnchorLink(meta.taskFolderRoot, meta.taskFolderMembers, worktreePath)
}

/** For a copy whose folder vanished: cleans its companions; false keeps the row (work left there). */
export async function releaseVanishedCopyCompanions(
  store: CompanionStore,
  worktreeId: string,
  worktreePath: string,
  hostId: ExecutionHostId
): Promise<boolean> {
  try {
    await assertCopyCompanionsClean(store, worktreeId, worktreePath, hostId)
    await cleanupCopyCompanions(store, worktreeId, worktreePath, hostId)
    return true
  } catch {
    return false
  }
}
