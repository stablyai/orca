import { OrcaRuntimeWithRecordPtyWorktree } from '../identity/pty-worktree-record'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import { hydratePtyParentSession } from '../ownership/terminal-parent-session'

export abstract class OrcaRuntimeWithRefreshPtyWorktreeRecordsFromController extends OrcaRuntimeWithRecordPtyWorktree {
  protected abstract refreshFloatingWorkspacePtyLiveness(): Set<string> | null

  protected override recordPtyWorktree(
    ptyId: string,
    worktreeId: string,
    state: Parameters<OrcaRuntimeWithRecordPtyWorktree['recordPtyWorktree']>[2] = {}
  ): ReturnType<OrcaRuntimeWithRecordPtyWorktree['recordPtyWorktree']> {
    const pty = super.recordPtyWorktree(ptyId, worktreeId, state)
    const tabId = state.tabId ?? this.paneOfPty(pty).tabId
    hydratePtyParentSession(
      pty,
      this.getWorkspaceSessionForWorktree(pty.worktreeId),
      pty.worktreeId,
      tabId
    )
    return pty
  }

  /** Synchronizes PTY tracking records with running daemon sessions, querying their foreground agent states. */
  protected async refreshPtyWorktreeRecordsFromController(
    resolvedWorktrees: ResolvedWorktree[],
    targetWorktreeId: string | null = null,
    deadline?: number
  ): Promise<Set<string> | null> {
    const inventory = await this.refreshPtyWorktreeRecordsWithControllerInventory(
      resolvedWorktrees,
      targetWorktreeId,
      deadline
    )
    return inventory ? new Set(inventory.livePtyIds) : null
  }
}
