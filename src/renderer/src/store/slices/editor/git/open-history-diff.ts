import { editorPlacementIntent } from '../tabs/editor-placement-intent'
import {
  buildEditorActiveResult,
  resolveEditorOpenTargetGroupId
} from '../tabs/editor-open-target-group'
import type { EditorSlice } from '../types/editor-slice'
import { joinGitFilePath, nestedRepoRootPath } from '@/lib/path'
import { worktreeRelativeRepoPath } from '#shared/git/nested-repo/nested-repo-paths'
import type { EditorOpenTargetOptions, OpenFile } from '../types/open-file'
import { withDiffContentReloadRequest } from '../file-ids/editor-file-ids'
import { editorOpenOwner, qualifyEditorContentId } from './editor-open-owner'
import { toBranchCompareSnapshot, toCommitCompareSnapshot } from './git-status-reconciliation'
import {
  buildPullRequestDiffEditorFileId,
  resolvePullRequestDiffSourceContext,
  toPullRequestDiffSnapshot
} from './pull-request-diff-identity'
import { resolveEditorPreviewIntent } from '../tabs/editor-preview-tab-setting'
import {
  getReplaceablePreviewFileId,
  openWorkspaceEditorItem,
  removeEditorStateForReplacedPreview
} from '../tabs/workspace-editor-item'
import type { EditorOpenCall } from '../opening/open-in-window-showing-file'
import type { AppStoreGet, AppStoreSet } from '../../../types'

type HistoryDiffPatch = Pick<
  OpenFile,
  'diffSource' | 'branchCompare' | 'commitCompare' | 'pullRequestDiff' | 'branchOldPath'
>

export function createOpenHistoryDiff(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<EditorSlice, 'openBranchDiff' | 'openCommitDiff' | 'openPullRequestFileDiff'> {
  const openSingleHistoryDiff = ({
    id,
    worktreeId,
    filePath,
    relativePath,
    language,
    diffPatch,
    contentOwner,
    call,
    options
  }: {
    id: string
    worktreeId: string
    filePath: string
    relativePath: string
    language: string
    diffPatch: HistoryDiffPatch
    contentOwner: ReturnType<typeof editorOpenOwner>
    call: EditorOpenCall
    options?: EditorOpenTargetOptions
  }): void => {
    const placementId = options?.placementWorkspaceId ?? worktreeId
    const intent = editorPlacementIntent(get, placementId, call)
    const isPreview = resolveEditorPreviewIntent(get(), options?.preview)
    let editorItemTargetGroupId = options?.targetGroupId
    set((s) => {
      intent.register(id)
      const targetGroupId =
        resolveEditorOpenTargetGroupId(s, placementId, options?.targetGroupId) ?? undefined
      editorItemTargetGroupId = targetGroupId

      const existing = s.openFiles.find((f) => f.id === id)
      if (existing) {
        const updatedPreview = isPreview ? existing.isPreview : false
        const reopenedDiff = withDiffContentReloadRequest({
          ...existing,
          mode: 'diff' as const,
          ...diffPatch,
          conflict: undefined,
          skippedConflicts: undefined,
          conflictReview: undefined,
          isPreview: updatedPreview,
          ...contentOwner
        })
        return {
          openFiles: s.openFiles.map((f) => (f.id === id ? reopenedDiff : f)),
          ...buildEditorActiveResult(s, placementId, id)
        }
      }
      const newFile: OpenFile = {
        id,
        filePath,
        relativePath,
        worktreeId,
        language,
        isDirty: false,
        mode: 'diff',
        ...diffPatch,
        conflict: undefined,
        skippedConflicts: undefined,
        conflictReview: undefined,
        isPreview: isPreview || undefined,
        ...contentOwner
      }
      if (isPreview) {
        const replaceablePreviewId = getReplaceablePreviewFileId(s, placementId, targetGroupId)
        const replaceablePreviewIndex = s.openFiles.findIndex(
          (file) => file.id === replaceablePreviewId
        )
        if (replaceablePreviewIndex !== -1) {
          return {
            openFiles: s.openFiles.map((file, index) =>
              index === replaceablePreviewIndex ? newFile : file
            ),
            ...removeEditorStateForReplacedPreview(s, s.openFiles[replaceablePreviewIndex], id),
            ...buildEditorActiveResult(s, placementId, id)
          }
        }
      }
      return {
        openFiles: [...s.openFiles, newFile],
        ...buildEditorActiveResult(s, placementId, id)
      }
    })
    intent.finish(() =>
      openWorkspaceEditorItem(
        get(),
        id,
        placementId,
        relativePath,
        'diff',
        isPreview,
        editorItemTargetGroupId
      )
    )
  }

  return {
    openBranchDiff: (worktreeId, worktreePath, entry, compare, language, options) => {
      const contentOwner = editorOpenOwner(get(), worktreeId, options)
      const branchCompare = toBranchCompareSnapshot(compare)
      const id = qualifyEditorContentId(
        `${worktreeId}::diff::branch::${compare.baseRef}::${branchCompare.compareVersion}::${entry.path}`,
        contentOwner.runtimeEnvironmentId,
        contentOwner.operationProvenance?.generation.route.executionHostId ?? undefined
      )
      openSingleHistoryDiff({
        id,
        worktreeId,
        filePath: joinGitFilePath(worktreePath, entry.path),
        relativePath: entry.path,
        language,
        diffPatch: {
          diffSource: 'branch',
          branchCompare,
          commitCompare: undefined,
          pullRequestDiff: undefined,
          branchOldPath: entry.oldPath
        },
        contentOwner,
        call: {
          action: 'openBranchDiff',
          args: [worktreeId, worktreePath, entry, compare, language, options]
        },
        options
      })
    },

    openCommitDiff: (worktreeId, worktreePath, entry, compare, language, options) => {
      const contentOwner = editorOpenOwner(get(), worktreeId, options)
      const commitCompare = toCommitCompareSnapshot(compare)
      const id = qualifyEditorContentId(
        `${worktreeId}::diff::commit::${commitCompare.compareVersion}::${entry.path}`,
        contentOwner.runtimeEnvironmentId,
        contentOwner.operationProvenance?.generation.route.executionHostId ?? undefined
      )
      const { repoSubpath } = commitCompare
      openSingleHistoryDiff({
        id,
        worktreeId,
        filePath: joinGitFilePath(nestedRepoRootPath(worktreePath, repoSubpath), entry.path),
        // Worktree-relative so notes key like the file's own; the loader strips it back for git.
        relativePath: worktreeRelativeRepoPath(repoSubpath, entry.path),
        language,
        diffPatch: {
          diffSource: 'commit',
          branchCompare: undefined,
          commitCompare,
          pullRequestDiff: undefined,
          branchOldPath: entry.oldPath
        },
        contentOwner,
        call: {
          action: 'openCommitDiff',
          args: [worktreeId, worktreePath, entry, compare, language, options]
        },
        options
      })
    },

    openPullRequestFileDiff: (worktreeId, worktreePath, entry, pullRequest, language, options) => {
      const state = get()
      const contentOwner = editorOpenOwner(state, worktreeId, options)
      const sourceContext = resolvePullRequestDiffSourceContext({
        pullRequest,
        owner: {
          ...contentOwner,
          runtimeEnvironmentIdExplicit: options?.runtimeEnvironmentId !== undefined
        },
        repos: state.repos
      })
      const scopedPullRequest =
        sourceContext !== undefined ? { ...pullRequest, sourceContext } : pullRequest
      const pullRequestDiff = toPullRequestDiffSnapshot(entry, scopedPullRequest)
      const id = buildPullRequestDiffEditorFileId({
        worktreeId,
        snapshot: pullRequestDiff,
        relativePath: entry.path,
        runtimeEnvironmentId: contentOwner.runtimeEnvironmentId,
        executionHostId:
          contentOwner.operationProvenance?.generation.route.executionHostId ?? undefined
      })
      openSingleHistoryDiff({
        id,
        worktreeId,
        filePath: joinGitFilePath(worktreePath || pullRequest.repoPath, entry.path),
        relativePath: entry.path,
        language,
        diffPatch: {
          diffSource: 'pull-request',
          branchCompare: undefined,
          commitCompare: undefined,
          pullRequestDiff,
          branchOldPath: entry.oldPath
        },
        contentOwner,
        call: {
          action: 'openPullRequestFileDiff',
          args: [worktreeId, worktreePath, entry, scopedPullRequest, language, options]
        },
        options
      })
    }
  }
}
