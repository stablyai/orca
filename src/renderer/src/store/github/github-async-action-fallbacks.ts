import { translate } from '@/i18n/i18n'
import type { DeferredActionFallbacks } from '../lazy-async-slice-actions'
import type { GitHubSlice } from './github-slice-contract'

const message = (error: unknown, fallback: string): string =>
  error instanceof Error ? error.message : fallback

const fieldWriteFailure = (error: unknown) => ({
  ok: false as const,
  error: {
    type: 'unknown' as const,
    message: message(
      error,
      translate('projectField.updateFailed', 'Failed to update project field')
    )
  }
})

// Each mirrors its action's own catch-all, so best-effort callers never see a chunk-load rejection.
export const gitHubAsyncActionFallbacks: DeferredActionFallbacks<
  GitHubSlice,
  | 'fetchProjectViewTable'
  | 'updateProjectFieldValue'
  | 'clearProjectFieldValue'
  | 'fetchWorkItemsAcrossRepos'
  | 'fetchWorkItemsNextPage'
  | 'countWorkItemsAcrossRepos'
  | 'fetchPRForBranch'
  | 'fetchIssue'
  | 'fetchPRChecks'
  | 'readPRComments'
  | 'fetchPRComments'
  | 'addPRReviewCommentReply'
  | 'setPRCommentReaction'
  | 'addPRConversationComment'
  | 'resolveReviewThread'
> = {
  fetchProjectViewTable: (error) => ({
    ok: false,
    error: {
      type: 'unknown',
      message: message(
        error,
        translate('projectViews.picker.viewFailed', 'Failed to fetch project view')
      )
    }
  }),
  updateProjectFieldValue: fieldWriteFailure,
  clearProjectFieldValue: fieldWriteFailure,
  fetchWorkItemsAcrossRepos: (error, repos, _perRepoLimit, _displayLimit, _query, options) => {
    const failureMessage = message(
      error,
      translate('auto.components.TaskPage.loadGitHubWorkFailed', 'Failed to load GitHub work.')
    )
    const failedRepos = repos.map((repo) => {
      const sourceContext = repo.sourceContext ?? options?.sourceContext
      return {
        repoId: repo.repoId,
        path: repo.path,
        ...(repo.executionHostId !== undefined ? { executionHostId: repo.executionHostId } : {}),
        ...(sourceContext !== undefined ? { sourceContext } : {}),
        message: failureMessage,
        errorType: 'unknown' as const
      }
    })
    return {
      items: [],
      failedCount: failedRepos.length,
      failedRepos,
      githubUnavailable: false,
      ...(failedRepos.length > 0 ? { requestFailureCount: failedRepos.length } : {})
    }
  },
  fetchWorkItemsNextPage: (_error, repos) => ({
    items: [],
    failedCount: repos.length,
    errorTypes: []
  }),
  countWorkItemsAcrossRepos: () => undefined,
  fetchPRForBranch: () => null,
  fetchIssue: () => null,
  fetchPRChecks: (error, _repoPath, _prNumber, _branch, _headSha, _prRepo, options) => {
    if (options?.throwOnError) {
      throw error
    }
    return []
  },
  readPRComments: () => null,
  fetchPRComments: () => [],
  addPRReviewCommentReply: (error) => ({ ok: false, error: message(error, String(error)) }),
  setPRCommentReaction: () => false,
  addPRConversationComment: (error) => ({ ok: false, error: message(error, String(error)) }),
  resolveReviewThread: () => false
}
