import { createGitCommitActionsApi } from './web-git-commit-actions-api'
import { callGitWriteRpc } from './web-git-write-rpc'
import { createGitHistoryApi } from './web-git-history-api'
import type { PreloadApi } from '../../../../../preload/api-types'
import { sharedPromiseSettlementWaiters } from '../../../../../shared/concurrency/promise-settlement-waiters'
import {
  callAbortableRuntimeEnvironment,
  RuntimeRpcDeadlineError,
  createRuntimeRpcAbortError
} from '../../../runtime/rpc/calls/abortable-runtime-environment-call'
import { unwrapRuntimeRpcResult } from '../../../runtime/rpc/calls/runtime-rpc-result'
import { toRuntimeWorktreeSelector } from '../../../runtime/rpc/targets/runtime-worktree-selector'
import { createWebGitRebaseApi } from './web-git-rebase-api'
import { translate } from '@/i18n/i18n'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { createWebGitAtRiskLocalFilesApi } from './web-git-at-risk-local-files-api'
import { mutateGitPath, mutateGitPaths, resolveGitConflict } from './web-git-mutations'
import { requireGitStageWorktreeScopeReceipt } from '../../../../../shared/git/paths/git-stage-worktree-scope'
import type { DiscardStagedReceipt } from '../../../../../shared/source-control/listing/source-control-discard-all-sequence'
import {
  requireActiveEnvironment,
  updateEnvironmentFromResponse
} from '../../runtime/client/web-runtime-session'
import {
  resolveRuntimeFilePath,
  resolveRuntimeWorktreeByPath
} from '../workspaces/web-runtime-worktree-catalog'

export const webGitStatusAbortControllers = new Map<string, AbortController>()

async function callRuntimeStatus<TResult>(
  method: 'git.status' | 'git.childCheckoutStatus',
  worktreePath: string,
  requestToken: string | undefined,
  options: object
): Promise<TResult> {
  const budget = method === 'git.childCheckoutStatus' ? 15_000 : undefined
  const controller = requestToken || budget !== undefined ? new AbortController() : undefined
  if (requestToken && controller) {
    webGitStatusAbortControllers.get(requestToken)?.abort()
    webGitStatusAbortControllers.set(requestToken, controller)
  }
  try {
    const deadline = budget === undefined ? undefined : performance.now() + budget
    const lookup = resolveRuntimeWorktreeByPath(worktreePath)
    const worktree = await sharedPromiseSettlementWaiters(lookup).wait({
      signal: controller?.signal,
      createAbortError: createRuntimeRpcAbortError,
      timeoutMs: budget,
      createTimeoutError: () => new RuntimeRpcDeadlineError(method)
    })
    const timeout = deadline === undefined ? undefined : Math.ceil(deadline - performance.now())
    if (timeout !== undefined && timeout <= 0) {
      throw new RuntimeRpcDeadlineError(method)
    }
    const params = { worktree: toRuntimeWorktreeSelector(worktree.id), ...options }
    if (!controller) {
      return await callRuntimeResult<TResult>(method, params, timeout)
    }
    const environment = requireActiveEnvironment()
    const response = await callAbortableRuntimeEnvironment(
      environment.id,
      method,
      params,
      timeout,
      controller.signal
    )
    updateEnvironmentFromResponse(environment, response)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Both callers pair their status method with its preload result type, which the abortable transport erases.
    return unwrapRuntimeRpcResult(response) as TResult
  } finally {
    if (requestToken && webGitStatusAbortControllers.get(requestToken) === controller) {
      webGitStatusAbortControllers.delete(requestToken)
    }
  }
}

export function createGitApi(): NonNullable<Partial<PreloadApi>['git']> {
  return {
    status: async ({
      worktreePath,
      includeIgnored,
      includeLineStats,
      bypassEffectiveUpstreamNegativeCache,
      reuseLineStats,
      branchLineTotalMergeBase,
      requestToken
    }) =>
      callRuntimeStatus('git.status', worktreePath, requestToken, {
        includeIgnored,
        includeLineStats,
        bypassEffectiveUpstreamNegativeCache,
        reuseLineStats,
        ...(branchLineTotalMergeBase ? { branchLineTotalMergeBase } : {})
      }),
    cancelStatus: async ({ requestToken }) => {
      webGitStatusAbortControllers.get(requestToken)?.abort()
    },
    setStatusUpstreamRefWatch: async () => {},
    childCheckoutStatus: async ({ worktreePath, childPath, requestToken }) =>
      callRuntimeStatus('git.childCheckoutStatus', worktreePath, requestToken, { childPath }),
    submoduleStatus: async ({ worktreePath, submodulePath, area }) => {
      const worktree = await resolveRuntimeWorktreeByPath(worktreePath)
      return callRuntimeResult('git.submoduleStatus', {
        worktree: toRuntimeWorktreeSelector(worktree.id),
        submodulePath,
        area
      })
    },
    checkIgnored: async ({ worktreePath, paths }) => {
      const worktree = await resolveRuntimeWorktreeByPath(worktreePath)
      return callRuntimeResult('git.checkIgnored', {
        worktree: toRuntimeWorktreeSelector(worktree.id),
        paths
      })
    },
    ...createWebGitAtRiskLocalFilesApi(),
    // Why: the "add huge folder to .gitignore" flow is desktop-only; the web runtime makes no offer, so return no candidates.
    findHugeFoldersToIgnore: async () => [],
    appendGitignore: async () => false,
    ...createGitHistoryApi(),
    mutationInFlight: async ({ worktreePath }) => {
      const worktree = await resolveRuntimeWorktreeByPath(worktreePath)
      return callRuntimeResult('git.mutationInFlight', {
        worktree: toRuntimeWorktreeSelector(worktree.id)
      })
    },
    conflictOperation: async ({ worktreePath }) => {
      const worktree = await resolveRuntimeWorktreeByPath(worktreePath)
      return callRuntimeResult('git.conflictOperation', {
        worktree: toRuntimeWorktreeSelector(worktree.id)
      })
    },
    abortMerge: async ({ worktreePath }) => {
      const worktree = await resolveRuntimeWorktreeByPath(worktreePath)
      await callRuntimeResult('git.abortMerge', {
        worktree: toRuntimeWorktreeSelector(worktree.id)
      })
    },
    ...createWebGitRebaseApi(),
    diff: async ({ worktreePath, filePath, staged, compareAgainstHead, oldPath, encoding }) => {
      const file = await resolveRuntimeFilePath(filePath, worktreePath)
      return callRuntimeResult('git.diff', {
        worktree: toRuntimeWorktreeSelector(file.worktree.id),
        filePath: file.relativePath,
        staged,
        compareAgainstHead,
        ...(encoding ? { encoding } : {}),
        ...(oldPath ? { oldPath } : {})
      })
    },
    branchCompare: async ({ worktreePath, baseRef, admissionTier }) => {
      const worktree = await resolveRuntimeWorktreeByPath(worktreePath)
      return callRuntimeResult('git.branchCompare', {
        worktree: toRuntimeWorktreeSelector(worktree.id),
        baseRef,
        ...(admissionTier ? { admissionTier } : {})
      })
    },
    commitCompare: async ({ worktreePath, commitId }) => {
      const worktree = await resolveRuntimeWorktreeByPath(worktreePath)
      return callRuntimeResult('git.commitCompare', {
        worktree: toRuntimeWorktreeSelector(worktree.id),
        commitId
      })
    },
    upstreamStatus: async ({ worktreePath, pushTarget, divergedProbeMode }) => {
      const worktree = await resolveRuntimeWorktreeByPath(worktreePath)
      return callRuntimeResult('git.upstreamStatus', {
        worktree: toRuntimeWorktreeSelector(worktree.id),
        pushTarget,
        ...(divergedProbeMode ? { divergedProbeMode } : {})
      })
    },
    fetch: ({ worktreePath, pushTarget, forSync }) =>
      callGitWriteRpc('git.fetch', worktreePath, { pushTarget, forSync }),
    syncFork: async ({ worktreePath, expectedUpstream }) => {
      const worktree = await resolveRuntimeWorktreeByPath(worktreePath)
      return callRuntimeResult(
        'git.forkSync',
        {
          worktree: toRuntimeWorktreeSelector(worktree.id),
          expectedUpstream
        },
        60_000
      )
    },
    push: ({ worktreePath, publish, forceWithLease, pushTarget }) =>
      callGitWriteRpc('git.push', worktreePath, { publish, forceWithLease, pushTarget }),
    pull: ({ worktreePath, pushTarget, afterFetch }) =>
      callGitWriteRpc('git.pull', worktreePath, { pushTarget, afterFetch }),
    fastForward: ({ worktreePath, pushTarget }) =>
      callGitWriteRpc('git.fastForward', worktreePath, { pushTarget }),
    rebaseFromBase: async ({ worktreePath, baseRef }) => {
      const worktree = await resolveRuntimeWorktreeByPath(worktreePath)
      return callRuntimeResult('git.rebaseFromBase', {
        worktree: toRuntimeWorktreeSelector(worktree.id),
        baseRef
      })
    },
    branchDiff: async ({ worktreePath, filePath, compare, oldPath, encoding }) => {
      const file = await resolveRuntimeFilePath(filePath, worktreePath)
      return callRuntimeResult('git.branchDiff', {
        worktree: toRuntimeWorktreeSelector(file.worktree.id),
        filePath: file.relativePath,
        compare,
        ...(encoding ? { encoding } : {}),
        oldPath
      })
    },
    commitDiff: async ({ worktreePath, filePath, commitOid, parentOid, oldPath, encoding }) => {
      const file = await resolveRuntimeFilePath(filePath, worktreePath)
      return callRuntimeResult('git.commitDiff', {
        worktree: toRuntimeWorktreeSelector(file.worktree.id),
        filePath: file.relativePath,
        commitOid,
        parentOid,
        ...(encoding ? { encoding } : {}),
        oldPath
      })
    },
    commit: ({ worktreePath, message }) => callGitWriteRpc('git.commit', worktreePath, { message }),
    ...createGitCommitActionsApi(),
    completeMerge: ({ worktreePath }) => callGitWriteRpc('git.completeMerge', worktreePath),
    generateCommitMessage: async () => ({
      success: false,
      error: translate(
        'auto.web.web.preload.api.9fc90740b6',
        'Commit message generation is unavailable in the web client.'
      )
    }),
    discoverCommitMessageModels: async () => ({
      success: false,
      error: translate(
        'auto.web.web.preload.api.e57c82d276',
        'Commit message model discovery is unavailable in the web client.'
      )
    }),
    cancelGenerateCommitMessage: () => Promise.resolve(),
    generatePullRequestFields: async () => ({
      success: false,
      error: translate(
        'auto.web.web.preload.api.b8a1618172',
        'Pull request detail generation is unavailable in the web client.'
      )
    }),
    cancelGeneratePullRequestFields: () => Promise.resolve(),
    stage: async ({ worktreePath, filePath }) => mutateGitPath('git.stage', worktreePath, filePath),
    resolveConflict: async ({ worktreePath, filePath, resolution }) =>
      resolveGitConflict(worktreePath, filePath, resolution),
    bulkStage: async ({ worktreePath, filePaths, scope }) => {
      if (!scope) {
        return mutateGitPaths('git.bulkStage', worktreePath, filePaths)
      }
      const worktree = await resolveRuntimeWorktreeByPath(worktreePath)
      // Why no paths: an older host strips `scope` and stages `filePaths`, so an empty list makes that a no-op.
      const reply = await callRuntimeResult<unknown>('git.bulkStage', {
        worktree: toRuntimeWorktreeSelector(worktree.id),
        filePaths: [],
        scope
      })
      requireGitStageWorktreeScopeReceipt(reply, scope)
    },
    unstage: async ({ worktreePath, filePath }) =>
      mutateGitPath('git.unstage', worktreePath, filePath),
    bulkUnstage: async ({ worktreePath, filePaths }) =>
      mutateGitPaths('git.bulkUnstage', worktreePath, filePaths),
    discard: async ({ worktreePath, filePath }) =>
      mutateGitPath('git.discard', worktreePath, filePath),
    bulkDiscard: async ({ worktreePath, filePaths, stagedPaths }) => {
      if (stagedPaths) {
        const worktree = await resolveRuntimeWorktreeByPath(worktreePath)
        return callRuntimeResult<DiscardStagedReceipt>('git.bulkDiscard', {
          worktree: toRuntimeWorktreeSelector(worktree.id),
          filePaths: [],
          stagedPaths
        })
      }
      for (const filePath of filePaths) {
        await mutateGitPath('git.discard', worktreePath, filePath)
      }
      return undefined
    },
    remoteFileUrl: async ({ worktreePath, relativePath, line, endLine }) => {
      const worktree = await resolveRuntimeWorktreeByPath(worktreePath)
      return callRuntimeResult('git.remoteFileUrl', {
        worktree: toRuntimeWorktreeSelector(worktree.id),
        relativePath,
        line,
        endLine
      })
    },
    remoteCommitUrl: async ({ worktreePath, sha }) => {
      const worktree = await resolveRuntimeWorktreeByPath(worktreePath)
      return callRuntimeResult('git.remoteCommitUrl', {
        worktree: toRuntimeWorktreeSelector(worktree.id),
        sha
      })
    }
  }
}
