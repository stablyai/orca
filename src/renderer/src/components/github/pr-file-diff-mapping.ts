import { isPRFileViewed } from './pr-file-content-size'
import type { DiffSection } from '@/components/editor/diff/sections/diff-section-types'
import {
  MAX_RENDERED_DIFF_COMBINED_CHARACTERS,
  MAX_RENDERED_DIFF_LINES_PER_SIDE,
  getLargeDiffRenderLimit,
  type LargeDiffRenderLimit
} from '../../../../shared/source-control/diff/large-diff-render-limit'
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
