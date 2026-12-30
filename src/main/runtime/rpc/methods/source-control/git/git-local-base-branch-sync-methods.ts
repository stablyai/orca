import { defineMethod, type RpcContext } from '../../../core'
import type { LocalBaseBranchSyncCall } from '../../../../integrations/git/runtime-git-sync-commands'
import {
  GitLocalBaseBranchSync,
  GitLocalBaseBranchSyncOperation,
  GitRetryStaleBase
} from '../../../../../../shared/rpc-contract/source-control/git-params'
import { defineGitUserActMethod } from './git-user-act-method'

// Why the caller: an operation's status and Undo answer only the client that started it.
function localBaseBranchSyncCall(
  operation: { worktree: string; repoId: string; operationId: string },
  context: RpcContext
): LocalBaseBranchSyncCall {
  return {
    ...operation,
    callerId: context.pairedDeviceId ?? context.clientId ?? 'host-owner'
  }
}

/** The "main not updated" card's Sync, its lost-reply status and its one Undo. */
export const GIT_LOCAL_BASE_BRANCH_SYNC_METHODS = [
  defineGitUserActMethod({
    name: 'git.syncLocalBaseBranch',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitLocalBaseBranchSync,
    handler: async (
      { localBranch, localOid, remoteOid, remoteTrackingRef, ...operation },
      context
    ) =>
      context.runtime.syncRuntimeLocalBaseBranch(localBaseBranchSyncCall(operation, context), {
        localBranch,
        localOid,
        remoteOid,
        ...(remoteTrackingRef ? { remoteTrackingRef } : {})
      })
  }),
  defineMethod({
    name: 'git.localBaseBranchSyncStatus',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitLocalBaseBranchSyncOperation,
    handler: async (operation, context) =>
      context.runtime.readRuntimeLocalBaseBranchSyncStatus(
        localBaseBranchSyncCall(operation, context)
      )
  }),
  defineGitUserActMethod({
    name: 'git.undoLocalBaseBranchSync',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitLocalBaseBranchSyncOperation,
    handler: async (operation, context) =>
      context.runtime.undoRuntimeLocalBaseBranchSync(localBaseBranchSyncCall(operation, context))
  }),
  // The "couldn't fetch" card's Try again.
  defineGitUserActMethod({
    name: 'git.retryStaleBase',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitRetryStaleBase,
    handler: async ({ worktree, baseRef }, { runtime }) =>
      runtime.retryRuntimeStaleBase(worktree, baseRef)
  })
]
