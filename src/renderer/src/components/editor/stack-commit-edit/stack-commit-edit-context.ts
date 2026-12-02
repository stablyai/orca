import { getEditorFileReadContext } from '@/lib/editor/file-operations/editor-file-operation-owner'
import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'
import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'

/** A single-commit diff tab: its modified side is that commit's blob, never the working tree. */
export function isCommitDiffTab(file: OpenFile): boolean {
  return (
    file.mode === 'diff' &&
    (file.diffSource === 'commit' || file.diffSource === 'combined-commit') &&
    Boolean(file.commitCompare?.commitOid)
  )
}

export function commitDiffWorktreePath(file: OpenFile): string {
  return file.diffSource === 'combined-commit'
    ? file.filePath
    : file.filePath.slice(0, file.filePath.length - file.relativePath.length - 1)
}

export function stackCommitGitContext(state: AppState, file: OpenFile): RuntimeGitContext {
  const worktreePath = commitDiffWorktreePath(file)
  const { target, connectionId } = getEditorFileReadContext(state, file, worktreePath)
  return { target, worktreeId: file.worktreeId, worktreePath, connectionId }
}

/** The stack is what the branch adds over its compare base; without one, any ancestor of HEAD. */
export function stackCommitBaseOid(state: AppState, worktreeId: string): string | null {
  return state.gitBranchCompareSummaryByWorktree[worktreeId]?.mergeBase ?? null
}

/**
 * Combined commit tabs that saved keep their commitCompare, since changing it rebuilds every
 * section (dropping other sections' drafts and undo); they remember the rewritten commit here.
 */
const rewrittenCommitOfTab = new Map<string, string>()

export function effectiveStackCommitOid(file: OpenFile): string | undefined {
  return rewrittenCommitOfTab.get(file.id) ?? file.commitCompare?.commitOid
}

export function pinTabToRewrittenCommit(fileId: string, commitOid: string): void {
  rewrittenCommitOfTab.set(fileId, commitOid)
}

export function remapPinnedTabCommits(rewritten: Record<string, string>): void {
  for (const [fileId, commitOid] of rewrittenCommitOfTab) {
    const next = rewritten[commitOid]
    if (next) {
      rewrittenCommitOfTab.set(fileId, next)
    }
  }
}
