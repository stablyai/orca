import { useCallback, useRef, type RefObject } from 'react'
import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import { getDiffCommentSource } from '@/lib/source-control/review/comments/diff-comment-compat'
import { joinHostRelativeFilePath } from '@/lib/path'
import { useAppStore } from '@/store'
import { listedPathSpelling } from '../../../../../../shared/git/status/git-path-decoration'
import { worktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import type {
  GitBranchChangeEntry,
  GitBranchCompareSummary
} from '../../../../../../shared/git/diff/git-diff-compare-types'
import type { DiffComment } from '../../../../../../shared/file-review/diff-comment-types'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { OpenFileOptions } from '@/store/slices/editor/types/editor-files-slice'
import {
  sourceControlScopeRuntimeEnvironmentId,
  useSourceControlScope
} from '../panel/worktree-scope'
import {
  cancelSourceControlEditorRevealFrames,
  requestSourceControlEditorRevealFrame
} from './editor-reveal-frames'

export type SourceControlNoteOpening = {
  handleOpenComment: (comment: DiffComment) => void
  setSourceControlRoot: (node: HTMLDivElement | null) => void
}

export function useSourceControlNoteOpening({
  activeWorktreeId,
  worktreePath,
  entries,
  branchEntries,
  branchSummary,
  handleOpenDiff,
  openCommittedDiff,
  sourceControlRef
}: {
  activeWorktreeId: string | null
  worktreePath: string | null
  entries: GitStatusEntry[]
  branchEntries: GitBranchChangeEntry[]
  branchSummary: GitBranchCompareSummary | null
  handleOpenDiff: (entry: GitStatusEntry) => void
  openCommittedDiff: (entry: GitBranchChangeEntry) => void
  sourceControlRef: RefObject<HTMLDivElement | null>
}): SourceControlNoteOpening {
  const scope = useSourceControlScope()
  const placementWorkspaceId = scope?.placementWorkspaceId
  const executionHostId = scope?.executionHostId
  const runtimeEnvironmentId = sourceControlScopeRuntimeEnvironmentId(scope)
  const pendingCommentEditorRevealFrameIdsRef = useRef<number[]>([])
  const noteOpenTokenRef = useRef(0)
  const setSourceControlRoot = useCallback(
    (node: HTMLDivElement | null) => {
      // Cancel surface-owned reveal frames on ref detach instead of waiting for passive effect cleanup.
      if (node === null) {
        noteOpenTokenRef.current += 1
        cancelSourceControlEditorRevealFrames(pendingCommentEditorRevealFrameIdsRef)
      }
      sourceControlRef.current = node
    },
    [sourceControlRef]
  )

  // Choose the owning diff by relative path: unstaged, then branch, then editor fallback.
  const handleOpenComment = useCallback(
    (comment: DiffComment) => {
      if (!activeWorktreeId || !worktreePath) {
        return
      }
      const filePath = comment.filePath
      const commentId = comment.id
      // A folder section opens the note in its folder's active group; the file stays the child worktree's.
      const placementGroupId = placementWorkspaceId
        ? useAppStore.getState().activeGroupIdByWorktree[placementWorkspaceId]
        : undefined
      const placement: OpenFileOptions | undefined = placementWorkspaceId
        ? {
            placementWorkspaceId,
            executionHostId,
            ...(placementGroupId ? { targetGroupId: placementGroupId } : {})
          }
        : undefined
      const scopedRuntime = runtimeEnvironmentId === undefined ? {} : { runtimeEnvironmentId }
      // Clear any dangling prior scroll request; only the diff branches below re-stamp it.
      const noteOpenToken = ++noteOpenTokenRef.current
      cancelSourceControlEditorRevealFrames(pendingCommentEditorRevealFrameIdsRef)
      useAppStore.getState().setScrollToDiffCommentId(null)
      if (getDiffCommentSource(comment) === 'markdown') {
        const absPath = joinHostRelativeFilePath(worktreePath, filePath)
        const language = detectLanguage(filePath)
        const opened = useAppStore.getState().openFile(
          {
            filePath: absPath,
            relativePath: filePath,
            worktreeId: activeWorktreeId,
            language,
            mode: 'edit',
            ...scopedRuntime
          },
          placement
        )
        const applyMarkdownNoteReveal = (targetFileId: string | undefined): void => {
          if (!targetFileId || noteOpenTokenRef.current !== noteOpenToken) {
            return
          }
          useAppStore.getState().setEditorViewMode(targetFileId, 'edit')
          useAppStore.getState().setMarkdownViewMode(targetFileId, 'source')
          useAppStore.getState().setPendingEditorReveal(null)
          requestSourceControlEditorRevealFrame(pendingCommentEditorRevealFrameIdsRef, () => {
            requestSourceControlEditorRevealFrame(pendingCommentEditorRevealFrameIdsRef, () => {
              if (noteOpenTokenRef.current !== noteOpenToken) {
                return
              }
              useAppStore.getState().setPendingEditorReveal({
                filePath: absPath,
                fileId: targetFileId,
                line: comment.lineNumber,
                column: 1,
                matchLength: 0
              })
              useAppStore.getState().setScrollToDiffCommentId(commentId)
            })
          })
        }
        if (typeof opened === 'string') {
          applyMarkdownNoteReveal(opened)
        } else {
          void opened.then(applyMarkdownNoteReveal)
        }
        return
      }
      const isBranchReady = branchSummary?.status === 'ready'
      const gitPath = listedPathSpelling(
        filePath,
        (path) =>
          entries.some((e) => e.path === path) ||
          (isBranchReady && branchEntries.some((e) => e.path === path)),
        () => worktreeHostFoldsUnicodeSpellings(activeWorktreeId, worktreePath)
      )
      const matches = entries.filter((e) => e.path === gitPath)
      const uncommitted =
        matches.find((e) => e.area === 'unstaged') ??
        matches.find((e) => e.area === 'untracked') ??
        matches[0]
      if (uncommitted) {
        handleOpenDiff(uncommitted)
        if (commentId) {
          useAppStore.getState().setScrollToDiffCommentId(commentId)
        }
        return
      }
      const branchEntry = isBranchReady ? branchEntries.find((e) => e.path === gitPath) : undefined
      if (branchEntry) {
        openCommittedDiff(branchEntry)
        if (commentId) {
          useAppStore.getState().setScrollToDiffCommentId(commentId)
        }
        return
      }
      // If both diffs lost the file, open changes-mode editor fallback so DiffViewer can consume the reveal request.
      const absPath = joinHostRelativeFilePath(worktreePath, filePath)
      const language = detectLanguage(filePath)
      const opened = useAppStore.getState().openFile(
        {
          filePath: absPath,
          relativePath: filePath,
          worktreeId: activeWorktreeId,
          language,
          mode: 'edit',
          ...scopedRuntime
        },
        placement
      )
      if (commentId) {
        const applyChangesFallback = (targetFileId: string | undefined): void => {
          if (!targetFileId || noteOpenTokenRef.current !== noteOpenToken) {
            return
          }
          useAppStore.getState().setEditorViewMode(targetFileId, 'changes')
          useAppStore.getState().setScrollToDiffCommentId(commentId)
        }
        if (typeof opened === 'string') {
          applyChangesFallback(opened)
        } else {
          void opened.then(applyChangesFallback)
        }
      }
    },
    [
      activeWorktreeId,
      branchEntries,
      executionHostId,
      placementWorkspaceId,
      runtimeEnvironmentId,
      branchSummary,
      entries,
      handleOpenDiff,
      openCommittedDiff,
      worktreePath
    ]
  )
  return { handleOpenComment, setSourceControlRoot }
}
