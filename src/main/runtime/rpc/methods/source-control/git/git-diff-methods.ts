import { defineMethod } from '../../../core'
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
function remoteDiffContentBudget(
  clientKind: 'mobile' | 'runtime' | undefined,
  requestId: string | undefined
): number | undefined {
  return clientKind && requestId ? remoteRpcContentBudget(requestId) : undefined
}

export const GIT_DIFF_METHODS = [
  defineMethod({
    name: 'git.diff',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitDiff,
    handler: async (params, { runtime, clientKind, requestId }) => {
      const diff = await runtime.getRuntimeGitDiff(
        params.worktree,
        params.filePath,
        params.staged,
        params.compareAgainstHead,
        remoteDiffContentBudget(clientKind, requestId),
        params.oldPath,
        { ...params.encoding, stagedInSubmodule: params.stagedInSubmodule },
        params.wakeWslDistro === true
      )
      // Mobile diffs are never editable, so they need no wrapping.
      return clientKind === 'runtime' ? toRemoteGitDiffReply(diff) : diff
    }
  }),
  defineMethod({
    name: 'git.branchDiff',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitBranchDiff,
    handler: async (params, { runtime, clientKind, requestId }) =>
      runtime.getRuntimeGitBranchDiff(
        params.worktree,
        params.compare,
        params.filePath,
        params.oldPath,
        remoteDiffContentBudget(clientKind, requestId),
        params.encoding,
        params.wakeWslDistro === true
      )
  }),
  defineMethod({
    name: 'git.commitDiff',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitCommitDiff,
    handler: async (params, { runtime, clientKind, requestId }) =>
      runtime.getRuntimeGitCommitDiff(
        params.worktree,
        {
          commitOid: params.commitOid,
          parentOid: params.parentOid,
          filePath: params.filePath,
          oldPath: params.oldPath
        },
        remoteDiffContentBudget(clientKind, requestId),
        params.encoding,
        params.wakeWslDistro === true
      )
  }),
  defineMethod({
    name: 'git.blame',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitBlame,
    handler: async (params, { runtime, clientKind, requestId }) => {
      const result = await runtime.getRuntimeGitBlame(
        params.worktree,
        params.filePath,
        params.knownHeadOid
      )
      const budget = remoteDiffContentBudget(clientKind, requestId)
      // The reply carries the HEAD text; past the remote reply budget it would be refused anyway.
      return result.kind === 'ready' &&
        budget !== undefined &&
        remoteRpcResultExceedsContentBudget(result, budget, ['headText'])
        ? { kind: 'too-large' as const }
        : result
    }
  })
]
