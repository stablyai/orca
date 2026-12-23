import {
  getPRFileContentsRenderLimit,
  getPRFileDiffResult
} from '@/components/github/pr-file-diff-mapping'
import { getStoredTextDiffResult } from '@/components/editor/diff/large-files/large-diff-section-content'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { DiffSection } from '@/components/editor/diff/sections/diff-section-types'
import type { GitDiffResult } from '../../../../shared/git/diff/git-diff-compare-types'
import type { GitLabMRFile, GitLabMRFileContents } from '../../../../shared/gitlab/gitlab-types'
import type { LargeDiffRenderLimit } from '../../../../shared/source-control/diff/large-diff-render-limit'

export type GitLabMRFileContentsRequest = {
  path: string
  oldPath?: string
  status: GitLabMRFile['status']
  baseSha: string
  headSha: string
}

export type GitLabMRFileDiffLoad = {
  result: GitDiffResult
  largeDiffRenderLimit: LargeDiffRenderLimit | null
  /** Set when the file could not be read; the Files tab then shows the raw diff rows with Retry. */
  error?: string
}

const EMPTY_TEXT: GitDiffResult = {
  kind: 'text',
  originalContent: '',
  modifiedContent: '',
  originalIsBinary: false,
  modifiedIsBinary: false
}

export async function loadGitLabMRFileDiff({
  file,
  refs,
  readContents
}: {
  file: GitLabMRFile
  /** diff_refs from the MR; absent on MRs GitLab has not computed a diff for. */
  refs: { baseSha?: string; headSha?: string }
  readContents: (request: GitLabMRFileContentsRequest) => Promise<GitLabMRFileContents>
}): Promise<GitLabMRFileDiffLoad> {
  // Only GitLab's own flag skips the read: isBinary is also set for empty diffs such as pure renames.
  if (file.binary) {
    return {
      result: {
        kind: 'binary',
        originalContent: '',
        modifiedContent: '',
        originalIsBinary: true,
        modifiedIsBinary: true
      },
      largeDiffRenderLimit: null
    }
  }
  if (!refs.baseSha || !refs.headSha) {
    return {
      result: EMPTY_TEXT,
      largeDiffRenderLimit: null,
      error: translate(
        'auto.components.GitLabItemDialog.diffRefsMissing',
        'Diff unavailable because the merge request commit SHAs are missing.'
      )
    }
  }
  try {
    const contents = await readContents({
      path: file.path,
      ...(file.oldPath ? { oldPath: file.oldPath } : {}),
      status: file.status,
      baseSha: refs.baseSha,
      headSha: refs.headSha
    })
    const result = getPRFileDiffResult(contents)
    const largeDiffRenderLimit =
      result.kind === 'text' ? getPRFileContentsRenderLimit(contents) : null
    return {
      result: getStoredTextDiffResult(result, largeDiffRenderLimit),
      largeDiffRenderLimit
    }
  } catch (error) {
    return {
      result: EMPTY_TEXT,
      largeDiffRenderLimit: null,
      error:
        readIpcErrorDetail(error) ??
        translate('auto.components.GitHubItemDialog.d9fa90b625', 'Failed to load diff.')
    }
  }
}

export type GitLabFileFallbackKind = 'read-error' | 'patch'

export function getGitLabFileFallbackKind(
  section: Pick<DiffSection, 'error' | 'loading' | 'collapsed' | 'largeDiffRenderLimit'>,
  diff: string | undefined
): GitLabFileFallbackKind | null {
  if (section.loading || section.collapsed) {
    return null
  }
  if (section.error) {
    return 'read-error'
  }
  // Over the size limit the viewer only shows a notice, so show GitLab's patch when there is one.
  return section.largeDiffRenderLimit?.limited && diff ? 'patch' : null
}
