import type { RuntimeResolvedWorktreeCache } from '../../workspaces/catalog/runtime-resolved-worktree-cache'
import type {
  RuntimePtyController,
  PtyControllerInventory
} from '../../terminal/lifecycle/runtime-pty-controller-contract'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import {
  includeTargetResolvedWorktree,
  type ResolvedWorktree
} from '../../workspaces/catalog/runtime-worktree-path-identity'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'

export type SessionPtyRecordsRefreshHost = {
  getController(): RuntimePtyController | null
  /** The last workspace listing, stale or not. */
  peekWorkspaces(): ReturnType<RuntimeResolvedWorktreeCache['peek']>
  listWorkspaces(): Promise<ResolvedWorktree[]>
  getFolderWorkspace(folderWorkspaceId: string): ResolvedWorktree | null
  buildWorkspace(worktreeId: string): ResolvedWorktree | null
  listKnownWorkspaces(worktreeId: string, target: ResolvedWorktree): ResolvedWorktree[]
  getSessionHostId(worktreeId: string): string | null
  refreshRecords(
    workspaces: ResolvedWorktree[],
    targetWorktreeId: string | null,
    targetConnectionId: string | null | undefined
  ): Promise<PtyControllerInventory | null>
}

/** Brings terminal records up to date before session tabs are read, asking only the target's own host. */
export class SessionPtyRecordsRefresh {
  private pendingFleetRefresh: Promise<PtyControllerInventory | null> | null = null

  constructor(private readonly host: SessionPtyRecordsRefreshHost) {}

  async refresh(targetWorktreeId: string | null = null): Promise<PtyControllerInventory | null> {
    // Targeted mobile polls must not queue behind an aggregate census that may
    // be waiting on an unrelated SSH provider.
    if (targetWorktreeId !== null && targetWorktreeId !== FLOATING_TERMINAL_WORKTREE_ID) {
      return this.perform(targetWorktreeId)
    }
    if (targetWorktreeId !== FLOATING_TERMINAL_WORKTREE_ID) {
      // Fleet-wide refreshes share one aggregate controller inventory.
      const pending = this.pendingFleetRefresh
      if (pending) {
        return pending
      }
      // Coalesce reconnect exit bursts into one authoritative daemon inventory instead of one cross-generation RPC per stale tab.
      const refresh = this.perform(targetWorktreeId).finally(() => {
        if (this.pendingFleetRefresh === refresh) {
          this.pendingFleetRefresh = null
        }
      })
      this.pendingFleetRefresh = refresh
      return refresh
    }
    return await this.perform(targetWorktreeId)
  }

  private async perform(targetWorktreeId: string | null): Promise<PtyControllerInventory | null> {
    const controller = this.host.getController()
    if (!controller?.listProcesses && !controller?.hasPty) {
      return null
    }
    // Floating PTYs need no Git/SSH workspace resolution.
    const isFloatingWorkspace = targetWorktreeId === FLOATING_TERMINAL_WORKTREE_ID
    const resolvedWorktrees = isFloatingWorkspace
      ? []
      : targetWorktreeId
        ? this.listForTarget(targetWorktreeId)
        : await this.host.listWorkspaces()
    // Query only the target's execution host; aggregate inventory can block behind unrelated SSH hosts.
    const targetExecutionHost = targetWorktreeId
      ? (resolvedWorktrees.find((worktree) => worktree.id === targetWorktreeId)?.hostId ??
        this.host.getSessionHostId(targetWorktreeId))
      : null
    const parsedTargetHost = targetExecutionHost ? parseExecutionHostId(targetExecutionHost) : null
    // Paired runtime workspaces have another controller; never substitute this machine's PTY provider.
    if (parsedTargetHost?.kind === 'runtime') {
      return null
    }
    const targetConnectionId =
      parsedTargetHost?.kind === 'ssh'
        ? parsedTargetHost.targetId
        : targetWorktreeId
          ? null
          : undefined
    if (
      targetConnectionId !== null &&
      this.host.getController()?.supportsForegroundProcessEvidence &&
      !(await this.host.getController()!.supportsForegroundProcessEvidence!(
        parsedTargetHost?.kind === 'ssh' ? parsedTargetHost.id : undefined
      ))
    ) {
      // Legacy relays ignore projection hints and would rescan the expensive process table on every mobile tick.
      return null
    }
    return await this.host.refreshRecords(resolvedWorktrees, targetWorktreeId, targetConnectionId)
  }

  /** Targeted mobile opens must not wait for an unrelated SSH/Git worktree scan. */
  private listForTarget(targetWorktreeId: string): ResolvedWorktree[] {
    const snapshot = this.host.peekWorkspaces()
    const cached = snapshot && snapshot.expiresAt > Date.now() ? snapshot.worktrees : null
    const targetWorktree =
      cached?.find((worktree) => worktree.id === targetWorktreeId) ??
      (() => {
        const scope = parseWorkspaceKey(targetWorktreeId)
        if (scope?.type === 'folder') {
          return this.host.getFolderWorkspace(scope.folderWorkspaceId)
        }
        return this.host.buildWorkspace(targetWorktreeId)
      })()
    if (!targetWorktree) {
      return []
    }
    return cached
      ? includeTargetResolvedWorktree(cached, targetWorktree)
      : this.host.listKnownWorkspaces(targetWorktreeId, targetWorktree)
  }
}
