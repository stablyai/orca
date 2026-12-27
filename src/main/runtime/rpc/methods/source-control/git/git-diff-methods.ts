import { defineMethod, type RpcContext } from '../../../core'
import type { GitDiffResult } from '#shared/git/diff/git-diff-compare-types'
import {
  assertGitDiffWithinTransportBudget,
  GIT_DIFF_STAGED_REPLY_CLIENT_CAPABILITY
} from '#shared/git/diff/git-diff-transport-budget'
import {
  RUNTIME_RPC_MAX_STAGED_REPLY_BYTES,
  RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY
} from '#shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import {
  remoteRpcContentBudget,
  remoteRpcResultExceedsContentBudget
} from '../../../../../../shared/remote-runtime/rpc/remote-rpc-content-budget'
import { toRemoteGitDiffReply } from '../../../../../../shared/git/diff/git-diff-symlink-reply'
import {
  GitBranchDiff,
  GitCommitDiff,
  GitBlame,
  GitDiff
} from '../../../../../../shared/rpc-contract/source-control/git-params'

// Only WebSocket callers set clientKind; local/in-process diffs retain uncapped fidelity.
function remoteDiffContentBudget({ clientKind, requestId }: RpcContext): number | undefined {
  return clientKind && requestId ? remoteRpcContentBudget(requestId) : undefined
}

function checkedDiffReply(
  diff: GitDiffResult,
  { clientKind, pairedDeviceParentId, requestId, clientCapabilities }: RpcContext,
  frameBudget: number | undefined
): GitDiffResult {
  const budget =
    diff.kind === 'text' &&
    clientKind === 'runtime' &&
    pairedDeviceParentId === undefined &&
    requestId &&
    clientCapabilities?.includes(GIT_DIFF_STAGED_REPLY_CLIENT_CAPABILITY) &&
    clientCapabilities.includes(RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY)
      ? remoteRpcContentBudget(requestId, RUNTIME_RPC_MAX_STAGED_REPLY_BYTES)
      : frameBudget
  return assertGitDiffWithinTransportBudget(diff, budget)
}

export const GIT_DIFF_METHODS = [
  defineMethod({
    name: 'git.diff',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitDiff,
    handler: async (params, ctx) => {
      const budget = remoteDiffContentBudget(ctx)
      const diff = await ctx.runtime.getRuntimeGitDiff(
        params.worktree,
        params.filePath,
        params.staged,
        params.compareAgainstHead,
        budget,
        params.oldPath,
        { ...params.encoding, stagedInSubmodule: params.stagedInSubmodule },
        params.wakeWslDistro === true
      )
      // Mobile diffs are never editable, so they need no wrapping.
      return checkedDiffReply(
        ctx.clientKind === 'runtime' ? toRemoteGitDiffReply(diff) : diff,
        ctx,
        budget
      )
    }
  }),
  defineMethod({
    name: 'git.branchDiff',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitBranchDiff,
    handler: async (params, ctx) => {
      const budget = remoteDiffContentBudget(ctx)
      const diff = await ctx.runtime.getRuntimeGitBranchDiff(
        params.worktree,
        params.compare,
        params.filePath,
        params.oldPath,
        budget,
        params.encoding,
        params.wakeWslDistro === true
      )
      return checkedDiffReply(diff, ctx, budget)
    }
  }),
  defineMethod({
    name: 'git.commitDiff',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitCommitDiff,
    handler: async (params, ctx) => {
      const budget = remoteDiffContentBudget(ctx)
      const diff = await ctx.runtime.getRuntimeGitCommitDiff(
        params.worktree,
        {
          commitOid: params.commitOid,
          parentOid: params.parentOid,
          filePath: params.filePath,
          oldPath: params.oldPath
        },
        budget,
        params.encoding,
        params.wakeWslDistro === true
      )
      return checkedDiffReply(diff, ctx, budget)
    }
  }),
  defineMethod({
    name: 'git.blame',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitBlame,
    handler: async (params, ctx) => {
      const result = await ctx.runtime.getRuntimeGitBlame(
        params.worktree,
        params.filePath,
        params.knownHeadOid
      )
      const budget = remoteDiffContentBudget(ctx)
      // The reply carries the HEAD text; past the remote reply budget it would be refused anyway.
      return result.kind === 'ready' &&
        budget !== undefined &&
        remoteRpcResultExceedsContentBudget(result, budget, ['headText'])
        ? { kind: 'too-large' as const }
        : result
    }
  })
]
