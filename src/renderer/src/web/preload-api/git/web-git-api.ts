import { createGitCommitActionsApi } from './web-git-commit-actions-api'
import { callGitWriteRpc } from './web-git-write-rpc'
import { createGitHistoryApi } from './web-git-history-api'
import type { PreloadApi } from '../../../../../preload/api-types'
import { callAbortableRuntimeEnvironment } from '../../../runtime/rpc/calls/abortable-runtime-environment-call'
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

export async function callAbortableRuntimeStatus<TResult>(
  requestToken: string,
  params: unknown
): Promise<TResult> {
  const environment = requireActiveEnvironment()
  webGitStatusAbortControllers.get(requestToken)?.abort()
  const controller = new AbortController()
  webGitStatusAbortControllers.set(requestToken, controller)
  try {
    const response = await callAbortableRuntimeEnvironment(
      environment.id,
      'git.status',
      params,
      undefined,
      controller.signal
    )
    updateEnvironmentFromResponse(environment, response)
    if (!response.ok) {
      throw new Error(response.error.message)
    }
    return response.result as TResult
  } finally {
    if (webGitStatusAbortControllers.get(requestToken) === controller) {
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
      includeUpstreamStatus,
      bypassEffectiveUpstreamNegativeCache,
      reuseLineStats,
      branchLineTotalMergeBase,
      requestToken,
      wakeWslDistro
    }) => {
      const worktree = await resolveRuntimeWorktreeByPath(worktreePath)
      const params = {
        worktree: toRuntimeWorktreeSelector(worktree.id),
        includeIgnored,
        includeLineStats,
        ...(includeUpstreamStatus === false ? { includeUpstreamStatus: false } : {}),
        bypassEffectiveUpstreamNegativeCache,
        reuseLineStats,
        ...(branchLineTotalMergeBase ? { branchLineTotalMergeBase } : {}),
        ...(wakeWslDistro ? { wakeWslDistro: true } : {})
      }
      // Why: no token = nothing to cancel (pooled); a token routes via the subscription bridge so cancelStatus can abort.
      if (!requestToken) {
        return callRuntimeResult('git.status', params)
      }
      return callAbortableRuntimeStatus(requestToken, params)
    },
    cancelStatus: async ({ requestToken }) => {
      webGitStatusAbortControllers.get(requestToken)?.abort()
    },
    setStatusUpstreamRefWatch: async () => {},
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
    diff: async ({
      worktreePath,
      filePath,
      staged,
      compareAgainstHead,
      oldPath,
      encoding,
      wakeWslDistro
    }) => {
      const file = await resolveRuntimeFilePath(filePath, worktreePath)
      return callRuntimeResult('git.diff', {
        worktree: toRuntimeWorktreeSelector(file.worktree.id),
        filePath: file.relativePath,
        staged,
        compareAgainstHead,
        ...(encoding ? { encoding } : {}),
        ...(oldPath ? { oldPath } : {}),
        ...(wakeWslDistro ? { wakeWslDistro: true } : {})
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
      // Only opening a commit asks, a user act; the desktop twin is ungated.
      return callRuntimeResult('git.commitCompare', {
        worktree: toRuntimeWorktreeSelector(worktree.id),
        commitId,
        wakeWslDistro: true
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
    syncFork: async ({ worktreePath, expectedUpstream, background }) => {
      const worktree = await resolveRuntimeWorktreeByPath(worktreePath)
      return callRuntimeResult(
        'git.forkSync',
        {
          worktree: toRuntimeWorktreeSelector(worktree.id),
          expectedUpstream,
          ...(background ? { background } : {})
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
    branchDiff: async ({ worktreePath, filePath, compare, oldPath, encoding, wakeWslDistro }) => {
      const file = await resolveRuntimeFilePath(filePath, worktreePath)
      return callRuntimeResult('git.branchDiff', {
        worktree: toRuntimeWorktreeSelector(file.worktree.id),
        filePath: file.relativePath,
        compare,
        ...(encoding ? { encoding } : {}),
        oldPath,
        ...(wakeWslDistro ? { wakeWslDistro: true } : {})
      })
    },
    commitDiff: async ({
      worktreePath,
      filePath,
      commitOid,
      parentOid,
      oldPath,
      encoding,
      wakeWslDistro
    }) => {
      const file = await resolveRuntimeFilePath(filePath, worktreePath)
      return callRuntimeResult('git.commitDiff', {
        worktree: toRuntimeWorktreeSelector(file.worktree.id),
        filePath: file.relativePath,
        commitOid,
        parentOid,
        ...(encoding ? { encoding } : {}),
        oldPath,
        ...(wakeWslDistro ? { wakeWslDistro: true } : {})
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
        endLine,
        // Only a click asks, a user act; the desktop twin is ungated.
        wakeWslDistro: true
      })
    },
    remoteCommitUrl: async ({ worktreePath, sha }) => {
      const worktree = await resolveRuntimeWorktreeByPath(worktreePath)
      return callRuntimeResult('git.remoteCommitUrl', {
        worktree: toRuntimeWorktreeSelector(worktree.id),
        sha,
        wakeWslDistro: true
      })
    }
  }
}
