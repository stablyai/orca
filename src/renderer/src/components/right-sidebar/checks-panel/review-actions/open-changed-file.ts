import { gitHubPRFileToBranchEntry } from '@/components/github/pr-file-diff-mapping'
import { appStoreActions } from '@/store/actions'
import type {
  EditorOpenTargetOptions,
  PullRequestDiffContext
} from '@/store/slices/editor/types/open-file'
import { detectLanguage } from '#shared/editor-language/editor-language-detect'
import type {
  GitBranchChangeEntry,
  GitBranchCompareSummary
} from '#shared/git/diff/git-diff-compare-types'
import type { GitHubPRFile } from '#shared/github/pull-requests/pull-request-types'

/** A file the review changes, as its source lists it. Only GitHub's own list tracks Viewed. */
export type ChangedFile = GitHubPRFile | GitBranchChangeEntry

export type ChangedFilesTarget = {
  worktreeId: string
  worktreePath: string
  /** The worktree's own comparison with the review's base. */
  branchCompare: GitBranchCompareSummary | null
  /** GitHub only: reads the review's own commits when the worktree is on another one. */
  pullRequest: PullRequestDiffContext | null
  placement?: Pick<
    EditorOpenTargetOptions,
    'placementWorkspaceId' | 'executionHostId' | 'runtimeEnvironmentId'
  >
}

export function asGitHubFile(file: ChangedFile): GitHubPRFile | null {
  return 'additions' in file ? file : null
}

export function asBranchEntry(file: ChangedFile): GitBranchChangeEntry {
  return 'additions' in file ? gitHubPRFileToBranchEntry(file) : file
}

/** The worktree only while its HEAD is the review's head, so unpushed commits stay out. */
export function changedFilesSource({
  branchCompare,
  pullRequest
}: Pick<ChangedFilesTarget, 'branchCompare' | 'pullRequest'>):
  | { kind: 'branch'; branchCompare: GitBranchCompareSummary }
  | { kind: 'pull-request'; pullRequest: PullRequestDiffContext }
  | { kind: 'loading' }
  | null {
  if (
    branchCompare?.status === 'ready' &&
    (!pullRequest || branchCompare.headOid === pullRequest.headSha)
  ) {
    return { kind: 'branch', branchCompare }
  }
  if (pullRequest) {
    return { kind: 'pull-request', pullRequest }
  }
  return branchCompare?.status === 'loading' ? { kind: 'loading' } : null
}

/** Names what a file's diff is read from, so a new source or commit reads it again. */
export function changedFilesSourceKey(target: ChangedFilesTarget): string {
  const source = changedFilesSource(target)
  switch (source?.kind) {
    case 'branch':
      return `branch:${source.branchCompare.mergeBase}:${source.branchCompare.headOid}`
    case 'pull-request':
      return `pull-request:${source.pullRequest.prNumber}:${source.pullRequest.baseSha}:${source.pullRequest.headSha}`
    default:
      return source?.kind ?? `none:${target.branchCompare?.status}`
  }
}

export function openChangedFile(target: ChangedFilesTarget, file: ChangedFile): void {
  const { worktreeId, worktreePath, placement } = target
  const source = changedFilesSource(target)
  const githubFile = asGitHubFile(file)
  const language = detectLanguage(file.path)
  if (source?.kind === 'branch') {
    appStoreActions.openBranchDiff(
      worktreeId,
      worktreePath,
      asBranchEntry(file),
      source.branchCompare,
      language,
      placement
    )
  } else if (source?.kind === 'pull-request' && githubFile) {
    appStoreActions.openPullRequestFileDiff(
      worktreeId,
      worktreePath,
      githubFile,
      source.pullRequest,
      language,
      placement
    )
  }
}
