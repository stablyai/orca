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

/** Opens the diff from the worktree only while its HEAD is the review's head, so unpushed commits stay out. */
export function openChangedFile(target: ChangedFilesTarget, file: ChangedFile): void {
  const { worktreeId, worktreePath, branchCompare, pullRequest, placement } = target
  const githubFile = asGitHubFile(file)
  const language = detectLanguage(file.path)
  if (
    branchCompare?.status === 'ready' &&
    (!pullRequest || branchCompare.headOid === pullRequest.headSha)
  ) {
    appStoreActions.openBranchDiff(
      worktreeId,
      worktreePath,
      asBranchEntry(file),
      branchCompare,
      language,
      placement
    )
  } else if (pullRequest && githubFile) {
    appStoreActions.openPullRequestFileDiff(
      worktreeId,
      worktreePath,
      githubFile,
      pullRequest,
      language,
      placement
    )
  }
}
