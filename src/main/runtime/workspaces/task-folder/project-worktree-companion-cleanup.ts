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
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import { isTaskFolderGitDirty, runTaskFolderGit } from './task-folder-git'
import { removeSymlinkOrJunction } from './task-folder-symlink'

type WorktreeMetaStore = {
  getWorktreeMetaForHost?: (
    worktreeId: string,
    executionHostId: ExecutionHostId
  ) => WorktreeMeta | undefined
  setWorktreeMeta?: (target: HostWorktreeTarget, updates: Partial<WorktreeMeta>) => WorktreeMeta
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.lstat(targetPath)
    return true
  } catch {
    return false
  }
}

async function readPendingManifestState(manifestPath: string): Promise<{
  pendingIds: Set<string>
  cleanupPending: boolean
  linkedRootEntries: string[]
} | null> {
  try {
    const raw = await fs.readFile(manifestPath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }
    const membersVal = 'members' in parsed ? parsed.members : undefined
    if (!Array.isArray(membersVal)) {
      return null
    }
    const ids = new Set<string>()
    for (const entry of membersVal) {
      if (
        entry &&
        typeof entry === 'object' &&
        'memberId' in entry &&
        typeof entry.memberId === 'string'
      ) {
        ids.add(entry.memberId)
      }
    }
    const cleanupPending = 'cleanupPending' in parsed && parsed.cleanupPending === true
    const rawLinked =
      'linkedRootEntries' in parsed && Array.isArray(parsed.linkedRootEntries)
        ? parsed.linkedRootEntries.filter((entry): entry is string => typeof entry === 'string')
        : []
    return { pendingIds: ids, cleanupPending, linkedRootEntries: rawLinked }
  } catch {
    return null
  }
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
  const unreadableMembers: string[] = []
  for (const member of args.members) {
    if (
      member.kind !== 'git' ||
      (normalizedAnchor !== null && path.resolve(member.checkoutPath) === normalizedAnchor)
    ) {
      continue
    }
    if (!(await pathExists(member.checkoutPath))) {
      continue
    }
    try {
      const dirty = await isTaskFolderGitDirty(member.checkoutPath)
      if (dirty) {
        dirtyMembers.push(member.displayName)
      }
    } catch {
      unreadableMembers.push(member.displayName)
    }
  }
  if (dirtyMembers.length > 0) {
    throw new Error(
      `Companion repositories have uncommitted changes: ${dirtyMembers.join(', ')}. Commit or stash changes, or force-remove the workspace.`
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
  const normalizedAnchor = args.anchorCheckoutPath ? path.resolve(args.anchorCheckoutPath) : null
  const manifestPath = path.join(args.taskFolderRoot, '.orca-task-folder.json')
  // On retry after partial failure, only revisit members still pending in the manifest.
  const manifestState = await readPendingManifestState(manifestPath)
  const targetMembers = (
    manifestState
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
          path.resolve(member.checkoutPath) !== path.resolve(member.sourcePath) &&
          (await pathExists(member.checkoutPath))
        ) {
          await removeSymlinkOrJunction(member.checkoutPath)
        }
      } else {
        const exists = await pathExists(member.checkoutPath)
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
          checkedOutBranch =
            (
              await runTaskFolderGit(member.checkoutPath, [
                'rev-parse',
                '--abbrev-ref',
                'HEAD'
              ]).catch(() => '')
            ).trim() || null
          const removeArgs = args.force
            ? ['worktree', 'remove', '--force', '--', member.checkoutPath]
            : ['worktree', 'remove', '--', member.checkoutPath]
          await runTaskFolderGit(member.sourcePath, removeArgs)
        } else {
          await runTaskFolderGit(member.sourcePath, ['worktree', 'prune']).catch(() => undefined)
        }
        // Only delete branches Orca created AND that were still checked out in this companion worktree.
        if (
          args.deleteBranch &&
          member.branch &&
          !member.branch.startsWith('-') &&
          member.branchCreatedByOrca === true &&
          checkedOutBranch === member.branch
        ) {
          const branchFlag = args.forceBranchDelete ? '-D' : '-d'
          await runTaskFolderGit(member.sourcePath, [
            'branch',
            branchFlag,
            '--',
            member.branch
          ]).catch(() => undefined)
        }
      }
    } catch {
      remainingMembers.push(member)
      failedMembers.push(member.displayName)
    }
  }

  if (failedMembers.length > 0) {
    args.onRemainingMembers?.(remainingMembers)
    // Preserve outstanding members in the manifest so a retry can complete cleanup.
    try {
      const existingRaw = await fs.readFile(manifestPath, 'utf8').catch(() => null)
      if (existingRaw) {
        const parsed: unknown = JSON.parse(existingRaw)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const updated = {
            ...parsed,
            members: remainingMembers,
            cleanupPending: true,
            updatedAt: Date.now()
          }
          await fs.writeFile(manifestPath, `${JSON.stringify(updated, null, 2)}\n`, 'utf8')
        }
      }
    } catch {
      // Keep existing manifest intact on write failure.
    }
    throw new Error(
      `Failed to remove companion checkouts: ${failedMembers.join(', ')}. Retry removal to clean up remaining members.`
    )
  }

  // Unlink loose top-level symlinks created from a plain-folder anchor without touching real files.
  for (const entryName of manifestState?.linkedRootEntries ?? []) {
    if (!entryName || entryName.includes('/') || entryName.includes('\\') || entryName === '..') {
      continue
    }
    const candidate = path.join(args.taskFolderRoot, entryName)
    const stat = await fs.lstat(candidate).catch(() => null)
    if (stat?.isSymbolicLink()) {
      await removeSymlinkOrJunction(candidate).catch(() => undefined)
    }
  }

  // Clean up empty intermediate directories created for nested relative member paths (e.g. services/api).
  const normalizedRoot = path.resolve(args.taskFolderRoot)
  for (const member of args.members) {
    let dir = path.dirname(path.resolve(member.checkoutPath))
    while (dir !== normalizedRoot && dir.startsWith(`${normalizedRoot}${path.sep}`)) {
      await fs.rmdir(dir).catch(() => undefined)
      dir = path.dirname(dir)
    }
  }

  await fs
    .rm(path.join(args.taskFolderRoot, '.orca'), { recursive: true, force: true })
    .catch(() => undefined)
  await fs.rm(manifestPath, { force: true }).catch(() => undefined)
  await fs.rmdir(args.taskFolderRoot).catch(() => undefined)
}
