import path from 'node:path'
import fs from 'node:fs/promises'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { HostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import { rethrowWslBridgeOfflineRefusal } from '../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { assertTaskFolderMembersOnlineForRemoval } from './task-folder-offline-member-refusal'
import { isTaskFolderGitDirty } from './task-folder-git'

export type WorktreeMetaStore = {
  getWorktreeMetaForHost?: (
    worktreeId: string,
    executionHostId: ExecutionHostId
  ) => WorktreeMeta | undefined
  setWorktreeMeta?: (target: HostWorktreeTarget, updates: Partial<WorktreeMeta>) => WorktreeMeta
}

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

export async function assertCompanionMembersCleanForRemoval(args: {
  members: readonly TaskFolderMemberCheckout[]
  anchorCheckoutPath: string
  force?: boolean
}): Promise<void> {
  assertTaskFolderMembersOnlineForRemoval(args.members)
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
      unreadableMembers.push(member.displayName)
      continue
    }
    try {
      const dirty = await isTaskFolderGitDirty(member.checkoutPath)
      if (dirty) {
        dirtyMembers.push(member.displayName)
      }
    } catch (error) {
      rethrowWslBridgeOfflineRefusal(error)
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
