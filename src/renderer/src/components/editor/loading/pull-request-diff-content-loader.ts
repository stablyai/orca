import type { GitDiffResult } from '#shared/git/diff/git-diff-compare-types'
import type { GitHubPRFileContents } from '#shared/github/pull-requests/pull-request-types'
import { translate } from '@/i18n/i18n'
import { resolvePullRequestDiffSourceContext } from '@/store/slices/editor/git/pull-request-diff-identity'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  pullRequestFileContentCache,
  type PRFileContentRequestArgs
} from '@/components/github/pr-file-content-cache'
import {
  getPRFileContentsRenderLimit,
  getPRFileDiffResult
} from '@/components/github/pr-file-diff-mapping'
import { getStoredTextDiffResult } from '../diff/large-files/large-diff-section-content'

export type PullRequestEditorDiffLoaderOptions = {
  wakeWslDistro?: boolean
  loadContents?: (args: PRFileContentRequestArgs) => Promise<GitHubPRFileContents>
}

export async function loadPullRequestEditorDiffContent(
  file: Pick<
    OpenFile,
    | 'relativePath'
    | 'branchOldPath'
    | 'pullRequestDiff'
    | 'runtimeEnvironmentId'
    | 'externalSshTargetId'
    | 'operationProvenance'
  >,
  options?: PullRequestEditorDiffLoaderOptions
): Promise<GitDiffResult> {
  const pullRequestDiff = file.pullRequestDiff
  if (!pullRequestDiff) {
    throw new Error('Missing pull request comparison for diff tab.')
  }
  if (!pullRequestDiff.baseSha || !pullRequestDiff.headSha) {
    throw new Error(
      translate(
        'auto.components.PullRequestPage.74660bd80b',
        'Diff unavailable because the PR commit SHAs are missing.'
      )
    )
  }
  const sourceContext = resolvePullRequestDiffSourceContext({
    pullRequest: pullRequestDiff,
    owner: file
  })
  if (pullRequestDiff.isBinary) {
    return {
      kind: 'binary',
      originalContent: '',
      modifiedContent: '',
      originalIsBinary: true,
      modifiedIsBinary: true
    }
  }

  const loadContents = options?.loadContents ?? pullRequestFileContentCache.load
  const contents = await loadContents({
    repoPath: pullRequestDiff.repoPath,
    repoId: pullRequestDiff.repoId,
    sourceContext,
    prNumber: pullRequestDiff.prNumber,
    prRepo: pullRequestDiff.prRepo,
    file: {
      path: file.relativePath,
      oldPath: pullRequestDiff.oldPath ?? file.branchOldPath,
      status: pullRequestDiff.fileStatus,
      additions: 0,
      deletions: 0,
      isBinary: false
    },
    headSha: pullRequestDiff.headSha,
    baseSha: pullRequestDiff.baseSha,
    ...(options?.wakeWslDistro ? { wakeWslDistro: true } : {})
  })

  const rawResult = getPRFileDiffResult(contents)
  if (rawResult.kind === 'binary') {
    // prFileContents does not return previewable image payloads, so drop any non-binary side body.
    return {
      ...rawResult,
      originalContent: '',
      modifiedContent: ''
    }
  }

  const largeDiffRenderLimit = getPRFileContentsRenderLimit(contents)
  const storedResult = getStoredTextDiffResult(rawResult, largeDiffRenderLimit)
  return storedResult.kind === 'text' ? { ...storedResult, largeDiffRenderLimit } : storedResult
}
