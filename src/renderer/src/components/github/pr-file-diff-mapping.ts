import type { editor as monacoEditor } from 'monaco-editor'
import { useCallback } from 'react'
import { countLinesWithoutAllocation } from '@/components/editor/diff/sections/diff-line-stats'
import type { DiffSectionItemProps } from '@/components/editor/diff/sections/diff-section-item-props'
import { isPRFileViewed } from './pr-file-content-size'
import type { DiffSection } from '@/components/editor/diff/sections/diff-section-types'
import {
  MAX_RENDERED_DIFF_COMBINED_CHARACTERS,
  MAX_RENDERED_DIFF_LINES_PER_SIDE,
  getLargeDiffRenderLimit,
  type LargeDiffRenderLimit
} from '../../../../shared/source-control/diff/large-diff-render-limit'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { TaskSourceContext } from '../../../../shared/work-items/task-source-context'
import type {
  GitBranchChangeEntry,
  GitDiffResult
} from '../../../../shared/git/diff/git-diff-compare-types'
import type { PRComment } from '../../../../shared/github/comments/comment-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../shared/github/repositories/repository-identity'
import type {
  GitHubPRFile,
  GitHubPRFileContents
} from '../../../../shared/github/pull-requests/pull-request-types'

export const PR_DIFF_OVERSCAN = 5

// Why: overflow is a sentinel; force reported size past the render budget so downstream checks reliably pick fallback mode.
const GITHUB_PR_RAW_CONTENT_OVERFLOW_CHARACTER_COUNT = MAX_RENDERED_DIFF_COMBINED_CHARACTERS + 1

export function mapPRFileStatus(status: GitHubPRFile['status']): GitBranchChangeEntry['status'] {
  switch (status) {
    case 'added':
      return 'added'
    case 'removed':
      return 'deleted'
    case 'renamed':
      return 'renamed'
    case 'copied':
      return 'copied'
    case 'changed':
    case 'modified':
    case 'unchanged':
      return 'modified'
  }
}

function getPRFileSectionKey(path: string): string {
  return `combined-commit:${path}`
}

export function indexPRFiles(files: readonly GitHubPRFile[]): {
  fileByPath: Map<string, GitHubPRFile>
  viewedSectionKeys: Set<string>
} {
  const fileByPath = new Map<string, GitHubPRFile>()
  const viewedSectionKeys = new Set<string>()
  for (const file of files) {
    fileByPath.set(file.path, file)
    if (isPRFileViewed(file)) {
      viewedSectionKeys.add(getPRFileSectionKey(file.path))
    }
  }
  return { fileByPath, viewedSectionKeys }
}

export function gitHubPRFileToBranchEntry(file: GitHubPRFile): GitBranchChangeEntry {
  return {
    path: file.path,
    oldPath: file.oldPath,
    status: mapPRFileStatus(file.status),
    added: file.additions,
    removed: file.deletions
  }
}

export function unloadedPRFileSection(
  entry: GitBranchChangeEntry,
  collapsed: boolean
): DiffSection {
  return {
    key: getPRFileSectionKey(entry.path),
    path: entry.path,
    oldPath: entry.oldPath,
    status: entry.status,
    added: entry.added,
    removed: entry.removed,
    originalContent: '',
    modifiedContent: '',
    collapsed,
    loading: true,
    error: undefined,
    dirty: false,
    diffResult: null,
    largeDiffRenderLimit: null
  }
}

export function getPRFileContentsRenderLimit(contents: GitHubPRFileContents): LargeDiffRenderLimit {
  if (!contents.originalTooLarge && !contents.modifiedTooLarge) {
    return getLargeDiffRenderLimit({
      originalContent: contents.original,
      modifiedContent: contents.modified
    })
  }

  return {
    limited: true,
    reason: 'character-count' as const,
    lineCounts: null,
    characterCount:
      contents.original.length +
      contents.modified.length +
      (contents.originalTooLarge ? GITHUB_PR_RAW_CONTENT_OVERFLOW_CHARACTER_COUNT : 0) +
      (contents.modifiedTooLarge ? GITHUB_PR_RAW_CONTENT_OVERFLOW_CHARACTER_COUNT : 0),
    limits: {
      maxLinesPerSide: MAX_RENDERED_DIFF_LINES_PER_SIDE,
      maxCombinedCharacters: MAX_RENDERED_DIFF_COMBINED_CHARACTERS
    }
  }
}

export function getPRFileDiffResult(contents: GitHubPRFileContents): GitDiffResult {
  if (contents.originalIsBinary) {
    return {
      kind: 'binary',
      originalContent: contents.original,
      modifiedContent: contents.modified,
      originalIsBinary: true,
      modifiedIsBinary: contents.modifiedIsBinary
    }
  }
  if (contents.modifiedIsBinary) {
    return {
      kind: 'binary',
      originalContent: contents.original,
      modifiedContent: contents.modified,
      originalIsBinary: false,
      modifiedIsBinary: true
    }
  }

  return {
    kind: 'text',
    originalContent: contents.original,
    modifiedContent: contents.modified,
    originalIsBinary: false,
    modifiedIsBinary: false
  }
}

const PATCH_CONTEXT_LINES = 3

/** GitHub takes comments on large diffs whose patch it omits, so those hunks come from the editor's diff. */
export function getPRFileCommentableLineNumbers(
  file: GitHubPRFile | undefined,
  modifiedContent: string,
  lineChanges: readonly monacoEditor.ILineChange[] | null
): readonly number[] | undefined {
  const fromPatch = file?.reviewCommentLineNumbers
  if (!file || fromPatch?.length !== 0 || file.additions + file.deletions === 0 || !lineChanges) {
    return fromPatch
  }
  // Monaco also breaks lines at a bare CR, so its numbers would put the comment on the wrong GitHub line.
  if (/\r(?!\n)/.test(modifiedContent)) {
    return fromPatch
  }
  // Monaco adds an empty last line after a trailing newline that GitHub's diff does not have.
  const lineCount = countLinesWithoutAllocation(modifiedContent)
  const lines = new Set<number>()
  for (const { modifiedStartLineNumber: start, modifiedEndLineNumber: end } of lineChanges) {
    // An end of 0 is a pure deletion after line `start`.
    const first = Math.max(1, (end === 0 ? start + 1 : start) - PATCH_CONTEXT_LINES)
    const last = Math.min(lineCount, (end === 0 ? start : end) + PATCH_CONTEXT_LINES)
    for (let line = first; line <= last; line += 1) {
      lines.add(line)
    }
  }
  return [...lines]
}

export function usePRFileCommentableLines(
  fileByPath: ReadonlyMap<string, GitHubPRFile>
): NonNullable<DiffSectionItemProps['getCommentableLineNumbers']> {
  // Why: an inline arrow here re-keys every mounted row's comment decorator on every render.
  return useCallback(
    (section, lineChanges) =>
      getPRFileCommentableLineNumbers(
        fileByPath.get(section.path),
        section.modifiedContent,
        lineChanges
      ),
    [fileByPath]
  )
}

export type PRFilesCombinedDiffViewerProps = {
  files: GitHubPRFile[]
  /** Files the pull request changes; more than `files` when the listing is capped. */
  fileTotal: number
  comments: PRComment[]
  repoPath: string
  repoId: string
  sourceContext?: TaskSourceContext | null
  prNumber: number
  prRepo?: GitHubOwnerRepo | null
  prUrl: string
  headSha: string | undefined
  baseSha: string | undefined
  pendingViewedPaths: ReadonlySet<string>
  onCommentAdded: (comment: PRComment) => void
  onViewedChange: (path: string, viewed: boolean) => Promise<boolean>
}

/** Names one pull request's Files view on one host. */
export function getPRFilesViewKey({
  repoId,
  repoPath,
  prNumber,
  prRepo,
  sourceContext
}: Pick<
  PRFilesCombinedDiffViewerProps,
  'repoId' | 'repoPath' | 'prNumber' | 'prRepo' | 'sourceContext'
>): string {
  return [
    repoId || repoPath,
    prNumber,
    prRepo ? githubRepoIdentityKey(prRepo) : '',
    sourceContext?.hostId ?? LOCAL_EXECUTION_HOST_ID
  ].join('\0')
}
