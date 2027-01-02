import fs from 'node:fs/promises'
import path from 'node:path'
import { clearTrustIfPrimaryCheckoutGone } from '../removal/worktree-removal-agent-trust-cleanup'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  hostWorktreeTarget,
  type HostWorktreeTarget
} from '#shared/worktree/host-qualified-identity'
import type { TaskFolderMemberCheckout } from '#shared/project/task-folder/task-folder-types'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { deleteBranchAfterWorktreeRemoval } from '../../../git/worktrees/removal/worktree-branch-removal'
import { getGitCurrentBranchName } from '#shared/git/refs/git-current-branch'
import {
  preserveStagedWorktreeDetachedHead,
  removeMissingWorktreeRegistration
} from '../../../git/worktrees/removal/missing-worktree-registration-removal'
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import { errorMessage } from '#shared/errors/error-message'
import { withoutDeletedNothingClaim } from '#shared/worktree/removal/removal'
import { rethrowWslBridgeOfflineRefusal } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { readMountPoints } from '../../../filesystem/undeletable-folder'
import { removeCompanionCheckout } from './companion-checkout-removal'
import { companionMarkerInodeMatches } from './companion-marker-identity'
import {
  assertCompanionMembersCleanForRemoval,
  assertCompanionSubmodulesSafe,
  assertNoWorktreeInsideCompanion,
  ensureCompanionsDeletable
} from './companion-removal-preflight'
import { isTaskFolderMemberDeleted } from './deleted-task-folder-member'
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

export { assertCompanionMembersCleanForRemoval, ensureCompanionsDeletable }

type WorktreeMetaStore = {
  getWorktreeMeta?: (worktreeId: string) => WorktreeMeta | undefined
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
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID,
  discardSubmoduleWork = false,
  options: {
    checkForcedChanges?: boolean
    beforeArchive?: boolean
    mounts?: Promise<string[]>
  } = {}
): Promise<void> {
  if (!store) {
    return
  }
  const meta = readWorktreeMetaForHost(store, worktreeId, hostId)
  if (!meta?.taskFolderMembers) {
    return
  }
  const mounts = options.beforeArchive ? undefined : (options.mounts ?? readMountPoints())
  // Before Git, whose status would wait on a drive that no longer answers.
  if (mounts) {
    await ensureCompanionsDeletable(meta, anchorCheckoutPath, { mounts, skipFolders: true })
  }
  await assertCompanionMembersCleanForRemoval({
    members: meta.taskFolderMembers,
    taskFolderRoot: meta.taskFolderRoot,
    worktreeId,
    anchorCheckoutPath,
    force,
    discardSubmoduleWork,
    checkForcedChanges: options.checkForcedChanges
  })
  if (mounts) {
    await ensureCompanionsDeletable(meta, anchorCheckoutPath, { mounts })
  }
}

export async function cleanupStoredWorktreeCompanions(
  store: WorktreeMetaStore | null | undefined,
  worktreeId: string,
  anchorCheckoutPath: string,
  options?: {
    force?: boolean
    discardSubmoduleWork?: boolean
    keepCompanionChanges?: boolean
    beforeCompanionDelete?: (path: string) => Promise<void>
    deleteBranch?: boolean
    hostId?: ExecutionHostId
    isRetry?: boolean
  }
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
    worktreeId,
    anchorCheckoutPath,
    force: options?.force,
    discardSubmoduleWork: options?.discardSubmoduleWork,
    keepCompanionChanges: options?.keepCompanionChanges,
    beforeCompanionDelete: options?.beforeCompanionDelete,
    deleteBranch: options?.deleteBranch,
    isRetry: options?.isRetry,
    onRemainingMembers: (remaining) => {
      store.setWorktreeMeta?.(hostWorktreeTarget({ id: worktreeId, hostId }), {
        taskFolderMembers: remaining
      })
    }
  }).catch(async (error: unknown) => {
    // Companion cleanup can fail after the primary checkout is gone, before the metadata purge.
    const sameOwner = () => {
      const owner = store.getWorktreeMeta?.(worktreeId)?.hostId
      return !owner || owner === hostId
    }
    await clearTrustIfPrimaryCheckoutGone(worktreeId, anchorCheckoutPath, sameOwner)
    throw error
  })
}

export async function cleanupCompanionMembersForWorktree(request: {
  taskFolderRoot: string
  members: readonly TaskFolderMemberCheckout[]
  anchorCheckoutPath: string
  worktreeId?: string
  force?: boolean
  discardSubmoduleWork?: boolean
  keepCompanionChanges?: boolean
  beforeCompanionDelete?: (path: string) => Promise<void>
  forceBranchDelete?: boolean
  deleteBranch?: boolean
  isRetry?: boolean
  onRemainingMembers?: (remaining: TaskFolderMemberCheckout[]) => void
}): Promise<void> {
  // As in the check before it, only kept changes may stop the delete of these repositories.
  const args = { ...request, force: request.force || request.keepCompanionChanges }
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
            await runTaskFolderGit(member.checkoutPath, ['rev-parse', '--git-dir']).catch(
              (error: unknown) => {
                rethrowWslBridgeOfflineRefusal(error)
                return ''
              }
            )
          ).trim()
          const liveGitDir = rawLiveGitDir ? path.resolve(member.checkoutPath, rawLiveGitDir) : null
          const liveStat = await fs.lstat(path.join(member.checkoutPath, '.git')).catch(() => null)

          if (
            member.gitdirPath &&
            (!liveGitDir || liveGitDir !== path.resolve(member.gitdirPath))
          ) {
            throw new Error(
              `Checkout identity mismatch for companion "${member.displayName}"; preserving replacement checkout`
            )
          }
          if (!liveStat || !companionMarkerInodeMatches(member.gitMarkerInode, liveStat.ino)) {
            throw new Error(
              `Checkout marker identity mismatch for companion "${member.displayName}"; preserving replacement checkout`
            )
          }
          checkedOutBranch = await getGitCurrentBranchName(async (gitArgs) => ({
            stdout: await runTaskFolderGit(member.checkoutPath, gitArgs)
          }))
          // Terminals wrote until teardown ended.
          await (args.keepCompanionChanges
            ? assertCompanionMembersCleanForRemoval({
                ...args,
                members: [member],
                checkForcedChanges: true
              })
            : assertCompanionSubmodulesSafe(member, args))
          await assertNoWorktreeInsideCompanion(member)
          await removeCompanionCheckout(member, checkedOutBranch, args)
        } else if (!args.force) {
          // A moved checkout can still depend on its original registration and index.
          if (!(await isTaskFolderMemberDeleted(member, args))) {
            throw new Error('Missing companion checkout')
          }
        } else if (await pathExists(member.sourcePath)) {
          await assertCompanionSubmodulesSafe(member, args)
          const wslDistro = parseWslUncPath(member.sourcePath)?.distro
          const companionGitOptions = wslDistro ? { wslDistro } : { keepDistrosStopped: true }
          await removeMissingWorktreeRegistration(member.sourcePath, member.checkoutPath, {
            ...companionGitOptions,
            force: args.force && args.discardSubmoduleWork === true,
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
    } catch (error) {
      remainingMembers.push(member)
      // The main checkout is already gone here.
      const reason = withoutDeletedNothingClaim(errorMessage(error))
      failedMembers.push(`${member.displayName} (${reason})`)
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
