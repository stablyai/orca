import fs from 'node:fs/promises'
import path from 'node:path'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  hostWorktreeTarget,
  type HostWorktreeTarget
} from '../../../../shared/worktree/host-qualified-identity'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { deleteBranchAfterWorktreeRemoval } from '../../../git/worktrees/removal/worktree-branch-removal'
import { getGitCurrentBranchName } from '../../../../shared/git/refs/git-current-branch'
import {
  preserveStagedWorktreeDetachedHead,
  removeMissingWorktreeRegistration
} from '../../../git/worktrees/removal/missing-worktree-registration-removal'
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import { readCompanionRemovalBlocker, removeCompanionCheckout } from './companion-checkout-removal'
import { runTaskFolderGit } from './task-folder-git'
import {
  assertPathContainedWithoutIntermediateSymlinks,
  assertRealTaskFolderRoot,
  cleanupLinkedRootEntriesAndEmptyParents,
  finalizeTaskFolderRootRemoval,
  patchRealManifestFile,
  readPendingManifestState,
  removeSymlinkOrJunction,
  verifyGitMemberCheckoutDir
} from './task-folder-symlink'

type WorktreeMetaStore = {
  getWorktreeMetaForHost?: (
    worktreeId: string,
    executionHostId: ExecutionHostId
  ) => WorktreeMeta | undefined
  setWorktreeMeta?: (target: HostWorktreeTarget, updates: Partial<WorktreeMeta>) => WorktreeMeta
}

const COMPANION_BRANCH_DELETE_TIMEOUT_MS = 15_000

async function pathExists(targetPath: string): Promise<boolean> {
  return (await fs.lstat(targetPath).catch(() => null)) !== null
}

export async function assertStoredWorktreeCompanionsClean(
  store: WorktreeMetaStore | null | undefined,
  worktreeId: string,
  anchorCheckoutPath: string,
  force?: boolean,
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): Promise<void> {
  if (!store) {
    return
  }
  const meta = readWorktreeMetaForHost(store, worktreeId, hostId)
  if (!meta?.taskFolderMembers) {
    return
  }
  await assertCompanionMembersCleanForRemoval({
    members: meta.taskFolderMembers,
    anchorCheckoutPath,
    force
  })
}

export async function cleanupStoredWorktreeCompanions(
  store: WorktreeMetaStore | null | undefined,
  worktreeId: string,
  anchorCheckoutPath: string,
  options?: { force?: boolean; deleteBranch?: boolean; hostId?: ExecutionHostId; isRetry?: boolean }
): Promise<void> {
  if (!store) {
    return
  }
  const hostId = options?.hostId ?? LOCAL_EXECUTION_HOST_ID
  const meta = readWorktreeMetaForHost(store, worktreeId, hostId)
  if (!meta?.taskFolderRoot || !meta.taskFolderMembers) {
    return
  }
  await cleanupCompanionMembersForWorktree({
    taskFolderRoot: meta.taskFolderRoot,
    members: meta.taskFolderMembers,
    anchorCheckoutPath,
    force: options?.force,
    deleteBranch: options?.deleteBranch,
    isRetry: options?.isRetry,
    onRemainingMembers: (remaining) => {
      store.setWorktreeMeta?.(hostWorktreeTarget({ id: worktreeId, hostId }), {
        taskFolderMembers: remaining
      })
    }
  })
}

export async function assertCompanionMembersCleanForRemoval(args: {
  members: readonly TaskFolderMemberCheckout[]
  anchorCheckoutPath: string
  force?: boolean
}): Promise<void> {
  if (args.force) {
    return
  }
  const normalizedAnchor = args.anchorCheckoutPath ? path.resolve(args.anchorCheckoutPath) : null
  const dirtyMembers: string[] = []
  const submoduleWorkMembers: string[] = []
  const unreadableMembers: string[] = []
  for (const member of args.members) {
    if (
      member.kind !== 'git' ||
      (normalizedAnchor !== null && path.resolve(member.checkoutPath) === normalizedAnchor)
    ) {
      continue
    }
    if (!(await pathExists(member.checkoutPath))) {
      unreadableMembers.push(member.displayName)
      continue
    }
    const blocker = await readCompanionRemovalBlocker(member.checkoutPath)
    if (blocker === 'dirty') {
      dirtyMembers.push(member.displayName)
    } else if (blocker === 'submodule-work') {
      submoduleWorkMembers.push(member.displayName)
    } else if (blocker === 'unreadable') {
      unreadableMembers.push(member.displayName)
    }
  }
  if (dirtyMembers.length > 0) {
    throw new Error(
      `Companion repositories have uncommitted changes: ${dirtyMembers.join(', ')}. Commit or stash changes, or force-remove the workspace.`
    )
  }
  if (submoduleWorkMembers.length > 0) {
    throw new Error(
      `Companion repositories have submodules that may hold the only copy of commits, stashes or ignored files: ${submoduleWorkMembers.join(', ')}. Push or remove that work, or force-remove the workspace.`
    )
  }
  if (unreadableMembers.length > 0) {
    throw new Error(
      `Could not verify git status for companion repositories: ${unreadableMembers.join(', ')}. Check repository health or force-remove the workspace.`
    )
  }
}

export async function cleanupCompanionMembersForWorktree(args: {
  taskFolderRoot: string
  members: readonly TaskFolderMemberCheckout[]
  anchorCheckoutPath: string
  force?: boolean
  forceBranchDelete?: boolean
  deleteBranch?: boolean
  isRetry?: boolean
  onRemainingMembers?: (remaining: TaskFolderMemberCheckout[]) => void
}): Promise<void> {
  const rootIdentity = await assertRealTaskFolderRoot(args.taskFolderRoot)
  const normalizedAnchor = args.anchorCheckoutPath ? path.resolve(args.anchorCheckoutPath) : null
  const manifestPath = path.join(args.taskFolderRoot, '.orca-task-folder.json')
  // On retry after partial failure, only revisit members still pending in the manifest.
  const manifestState = rootIdentity ? await readPendingManifestState(manifestPath) : null
  const targetMembers = (
    args.isRetry && manifestState?.cleanupPending
      ? args.members.filter((member) => manifestState.pendingIds.has(member.memberId))
      : [...args.members]
  ).sort(
    (left, right) =>
      path.resolve(right.checkoutPath).length - path.resolve(left.checkoutPath).length
  )
  const remainingMembers: TaskFolderMemberCheckout[] = []
  const failedMembers: string[] = []

  for (const member of targetMembers) {
    if (normalizedAnchor !== null && path.resolve(member.checkoutPath) === normalizedAnchor) {
      continue
    }
    try {
      if (member.kind === 'folder') {
        if (
          rootIdentity &&
          path.resolve(member.checkoutPath) !== path.resolve(member.sourcePath) &&
          (await assertPathContainedWithoutIntermediateSymlinks(rootIdentity, member.checkoutPath))
        ) {
          const stat = await fs.lstat(member.checkoutPath).catch(() => null)
          if (stat?.isSymbolicLink()) {
            await removeSymlinkOrJunction(member.checkoutPath)
          }
        }
      } else {
        const exists = await verifyGitMemberCheckoutDir(
          rootIdentity,
          member.checkoutPath,
          member.displayName
        )
        let checkedOutBranch: string | null = null
        if (exists) {
          if (!member.gitMarkerInode || member.gitMarkerIdentityOrigin !== 'creation') {
            throw new Error(
              `Cannot verify creation-time checkout identity for legacy companion "${member.displayName}"; preserving checkout for explicit cleanup`
            )
          }
          const rawLiveGitDir = (
            await runTaskFolderGit(member.checkoutPath, ['rev-parse', '--git-dir']).catch(() => '')
          ).trim()
          const liveGitDir = rawLiveGitDir ? path.resolve(member.checkoutPath, rawLiveGitDir) : null
          const liveStat = await fs.lstat(path.join(member.checkoutPath, '.git')).catch(() => null)
          const liveInode = liveStat ? `${liveStat.dev}:${liveStat.ino}` : null

          if (member.gitdirPath) {
            if (!liveGitDir || liveGitDir !== path.resolve(member.gitdirPath)) {
              throw new Error(
                `Checkout identity mismatch for companion "${member.displayName}"; preserving replacement checkout`
              )
            }
          }
          if (!liveInode || liveInode !== member.gitMarkerInode) {
            throw new Error(
              `Checkout marker identity mismatch for companion "${member.displayName}"; preserving replacement checkout`
            )
          }
          checkedOutBranch = await getGitCurrentBranchName(async (gitArgs) => ({
            stdout: await runTaskFolderGit(member.checkoutPath, gitArgs)
          }))
          await removeCompanionCheckout(member, args.force === true)
        } else if (!args.force) {
          // A moved checkout can still depend on its original registration and index.
          throw new Error('Missing companion checkout')
        } else if (await pathExists(member.sourcePath)) {
          const wslDistro = parseWslUncPath(member.sourcePath)?.distro
          const companionGitOptions = wslDistro ? { wslDistro } : {}
          await removeMissingWorktreeRegistration(member.sourcePath, member.checkoutPath, {
            ...companionGitOptions,
            force: args.force,
            beforeDisposeStaged: async (stagedDir) => {
              await preserveStagedWorktreeDetachedHead(
                stagedDir,
                member.sourcePath,
                member.checkoutPath,
                { branch: member.branch ?? '', head: '' },
                companionGitOptions
              )
            }
          })
        }
        // Only delete branches Orca created AND that were still checked out in this companion worktree.
        if (
          args.deleteBranch &&
          member.branch &&
          !member.branch.startsWith('-') &&
          member.branchCreatedByOrca === true &&
          checkedOutBranch === member.branch
        ) {
          const wslDistro = parseWslUncPath(member.sourcePath)?.distro
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), COMPANION_BRANCH_DELETE_TIMEOUT_MS)
          try {
            await deleteBranchAfterWorktreeRemoval(member.sourcePath, member.branch, '', {
              forceBranchDelete: args.forceBranchDelete === true,
              signal: controller.signal,
              ...(wslDistro ? { wslDistro } : {})
            }).catch(() => undefined)
          } finally {
            clearTimeout(timer)
          }
        }
      }
    } catch {
      remainingMembers.push(member)
      failedMembers.push(member.displayName)
    }
  }

  if (failedMembers.length > 0) {
    args.onRemainingMembers?.(remainingMembers)
    if (rootIdentity) {
      try {
        await patchRealManifestFile(rootIdentity, manifestPath, {
          members: remainingMembers,
          cleanupPending: true
        })
      } catch {
        // Keep existing manifest intact on write failure.
      }
    }
    // Retried removals only retain failed checkouts, so prune empty parents of completed ones now.
    await cleanupLinkedRootEntriesAndEmptyParents(
      rootIdentity,
      args.taskFolderRoot,
      [],
      targetMembers
        .filter((member) => !remainingMembers.includes(member))
        .map((member) => member.checkoutPath)
    ).catch(() => undefined)
    throw new Error(
      `Failed to remove companion checkouts: ${failedMembers.join(', ')}. Retry removal to clean up remaining members.`
    )
  }

  await cleanupLinkedRootEntriesAndEmptyParents(
    rootIdentity,
    args.taskFolderRoot,
    manifestState?.linkedRootEntries ?? [],
    args.members.map((member) => member.checkoutPath)
  )

  await finalizeTaskFolderRootRemoval(rootIdentity, args.taskFolderRoot, manifestPath)
}
