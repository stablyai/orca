import { type FileDiffMetadata, parseDiffFromFile } from '@pierre/diffs'
import { withDiffSectionLoadTimeout } from '@/components/editor/combined-diff/load-sections/combined-diff-section-load-timeout'
import { buildDiffContentRead } from '@/components/editor/loading/useEditorPanelDiffContentLoader'
import { translate } from '@/i18n/i18n'
import { joinGitFilePath } from '@/lib/path'
import { gitDiffEncodingFromSettings } from '@/runtime/source-control/git/runtime-git-diff-client'
import { useAppStore } from '@/store'
import { editorOpenOwner } from '@/store/slices/editor/git/editor-open-owner'
import { toBranchCompareSnapshot } from '@/store/slices/editor/git/git-status-reconciliation'
import {
  resolvePullRequestDiffSourceContext,
  toPullRequestDiffSnapshot
} from '@/store/slices/editor/git/pull-request-diff-identity'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { GitBranchChangeEntry, GitDiffResult } from '#shared/git/diff/git-diff-compare-types'
import { gitDiffEncodingKey } from '#shared/git/diff/git-diff-encoding'
import { getLargeDiffRenderLimit } from '#shared/source-control/diff/large-diff-render-limit'
import {
  asBranchEntry,
  asGitHubFile,
  type ChangedFile,
  type ChangedFilesTarget,
  changedFilesSource
} from './open-changed-file'

export type ChangedFileDiff =
  | { kind: 'diff'; diff: FileDiffMetadata }
  | { kind: 'image'; original: string; modified: string; mimeType?: string }
  | { kind: 'too-large'; reason: 'read' | 'connection' | 'render' }
  | { kind: 'binary' | 'renamed' | 'unchanged' }

/** Both whole files go to the parser, so the lines between hunks can be opened. */
export function toChangedFileDiff(
  result: GitDiffResult,
  { path, oldPath }: Pick<GitBranchChangeEntry, 'path' | 'oldPath'>,
  cacheKey: string
): ChangedFileDiff {
  const { originalContent, modifiedContent } = result
  if (result.kind === 'binary') {
    if (result.tooLarge) {
      return { kind: 'too-large', reason: result.tooLargeForConnection ? 'connection' : 'read' }
    }
    return result.isImage
      ? {
          kind: 'image',
          original: originalContent,
          modified: modifiedContent,
          mimeType: result.mimeType
        }
      : { kind: 'binary' }
  }
  if ((result.largeDiffRenderLimit ?? getLargeDiffRenderLimit(result)).limited) {
    return { kind: 'too-large', reason: 'render' }
  }
  if (originalContent === modifiedContent) {
    return { kind: oldPath && oldPath !== path ? 'renamed' : 'unchanged' }
  }
  const diff = parseDiffFromFile(
    { name: oldPath ?? path, contents: originalContent, cacheKey: `${cacheKey}:original` },
    { name: path, contents: modifiedContent, cacheKey: `${cacheKey}:modified` },
    { context: 3, preferredDiffLib: '@pierre/patches' }
  )
  return diff.hunks.length > 0 ? { kind: 'diff', diff } : { kind: 'unchanged' }
}

/** Reads a file as its editor diff tab does, so both show the same host, commits and encoding. */
export async function loadChangedFileDiff(
  target: ChangedFilesTarget,
  file: ChangedFile,
  wakeWslDistro: boolean
): Promise<ChangedFileDiff | { kind: 'waiting' }> {
  const { worktreeId, worktreePath, placement } = target
  const source = changedFilesSource(target)
  if (source?.kind === 'loading') {
    return { kind: 'waiting' }
  }
  const entry = asBranchEntry(file)
  const githubFile = asGitHubFile(file)
  const state = useAppStore.getState()
  const owner = editorOpenOwner(state, worktreeId, placement)
  let diffSource: Pick<OpenFile, 'diffSource' | 'branchCompare' | 'pullRequestDiff'>
  if (source?.kind === 'branch') {
    diffSource = {
      diffSource: 'branch',
      branchCompare: toBranchCompareSnapshot(source.branchCompare)
    }
  } else if (source?.kind === 'pull-request' && githubFile) {
    const sourceContext = resolvePullRequestDiffSourceContext({
      pullRequest: source.pullRequest,
      owner: {
        ...owner,
        runtimeEnvironmentIdExplicit: placement?.runtimeEnvironmentId !== undefined
      },
      repos: state.repos
    })
    diffSource = {
      diffSource: 'pull-request',
      pullRequestDiff: toPullRequestDiffSnapshot(githubFile, {
        ...source.pullRequest,
        sourceContext
      })
    }
  } else {
    throw new Error(
      target.branchCompare?.errorMessage ??
        translate(
          'auto.components.editor.CombinedDiffViewer.diffLoadFailed',
          'Unable to load diff.'
        )
    )
  }
  const encoding = gitDiffEncodingFromSettings(state.settings)
  const read = buildDiffContentRead({
    file: {
      id: entry.path,
      filePath: joinGitFilePath(worktreePath, entry.path),
      relativePath: entry.path,
      worktreeId,
      language: '',
      isDirty: false,
      mode: 'diff',
      branchOldPath: entry.oldPath,
      ...diffSource,
      ...owner
    },
    effectiveDiffSource: diffSource.diffSource,
    compareAgainstHead: false,
    wake: wakeWslDistro ? { wakeWslDistro } : undefined,
    encoding,
    encodingKey: gitDiffEncodingKey(encoding)
  })
  return toChangedFileDiff(await withDiffSectionLoadTimeout(read.start()), entry, read.key)
}
