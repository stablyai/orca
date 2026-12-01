import type {
  StackCommitEditability,
  StackCommitEditTarget,
  StackCommitFileRewriteRequest,
  StackCommitFileRewriteResult
} from '../../../shared/git/history/stack-commit-edit-types'
import type {
  ContinueRebaseAction,
  ContinueRebaseRequest,
  ContinueRebaseResult,
  RebaseFromBaseResult
} from '../../../shared/git/status/git-status-types'
import { ipcRenderer } from 'electron'

/** Rebases: from the base, stepping through a stopped one, and replaying the stack after a commit edit. */
export const gitRebaseApi = {
  rebaseFromBase: (args: {
    worktreePath: string
    baseRef: string
    connectionId?: string
  }): Promise<RebaseFromBaseResult> => ipcRenderer.invoke('git:rebaseFromBase', args),
  continueRebase: (
    args: {
      worktreePath: string
      connectionId?: string
      action?: ContinueRebaseAction
    } & ContinueRebaseRequest
  ): Promise<ContinueRebaseResult> => ipcRenderer.invoke('git:continueRebase', args),
  rebaseAutoStash: (args: { worktreePath: string; connectionId?: string }): Promise<boolean> =>
    ipcRenderer.invoke('git:rebaseAutoStash', args),
  stackCommitEditability: (
    args: { worktreePath: string; connectionId?: string } & StackCommitEditTarget
  ): Promise<StackCommitEditability> => ipcRenderer.invoke('git:stackCommitEditability', args),
  rewriteStackCommitFile: (
    args: { worktreePath: string; connectionId?: string } & StackCommitFileRewriteRequest
  ): Promise<StackCommitFileRewriteResult> => ipcRenderer.invoke('git:rewriteStackCommitFile', args)
}
