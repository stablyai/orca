import { createKeyedTrailingEdgeCoalescer } from '../../client/events/keyed-trailing-edge-coalescer'
import { isRestoreSpawnIntent } from '#shared/terminal/pty/admission/spawn-admission-contract'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { isOwnerPty } from '../records/pty-audience'
import {
  agentPaneWorkspace,
  type AgentPaneWorkspace
} from '../../../agent-hooks/observations/agent-transition-detector'
import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '#shared/sidebar-list/feed/sidebar-inputs-switch'
import { HEADLESS_RUNTIME_WINDOW_ID } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  isWslMoveProjectBlocked,
  wslMoveProjectRefForWorkspace
} from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import {
  readWorkspaceRecord,
  writeWorkspaceRecord
} from '../../workspaces/metadata/workspace-activity-records'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { LivePtyHandle } from '../identity/terminal-handle-records'
import type { RuntimeTerminalCreate } from '#shared/terminal/runtime/runtime-terminal-create-contract'
import type { TerminalCreateOptions } from '../launch/terminal-create-options'
import type { RuntimeTerminalSplit } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

export type WindowlessTerminalActivityHost = {
  getStore(): RuntimeStore | null
  getAuthoritativeWindowId(): number | null
  getLivePty(handle: string): LivePtyHandle | null
  isOwnerPtyId(ptyId: string): boolean
  notifyFolderWorkspaceChanged(): void
  invalidateResolvedWorktrees(): void
  notifyWorktreesChanged(repoId: string, options: { invalidateGitScans: false }): void
}

/** A window stamps Recent when a terminal starts or exits; on a headless host main does, so its
 *  phones still sort by it. */
export class WindowlessTerminalActivity {
  // Coalesce bursts (a fleet's terminal starts, streaming titles) into one re-list notice; store writes already landed.
  readonly stampNotices = createKeyedTrailingEdgeCoalescer(
    (worktreeId) => this.notifyStamped(worktreeId),
    { flushMs: 50, maxWaitMs: 250 }
  )

  constructor(private readonly host: WindowlessTerminalActivityHost) {}

  // A reattach, a saved session's resume, or a pane started again is no new work in the workspace;
  // a teammate's own terminal is none of the owner's Recent.
  noteCreated(created: RuntimeTerminalCreate, opts: TerminalCreateOptions | undefined): void {
    if (
      this.stampsActivity() &&
      (!created.ptyId || this.host.isOwnerPtyId(created.ptyId)) &&
      !created.isReattach &&
      !isRestoreSpawnIntent(opts?.spawnIntent) &&
      !opts?.reopensPane
    ) {
      const hostId = created.executionHostId
      this.stamp({
        worktreeId: created.worktreeId,
        sshHostId: parseExecutionHostId(hostId)?.kind === 'ssh' ? (hostId ?? null) : null
      })
    }
  }

  noteSplit(split: RuntimeTerminalSplit): void {
    const pty = this.stampsActivity() ? this.host.getLivePty(split.handle)?.pty : null
    if (pty && isOwnerPty(pty.ptyId, pty)) {
      this.stamp(agentPaneWorkspace(pty.worktreeId, pty.connectionId))
    }
  }

  noteEnded(pty: RuntimePtyWorktreeRecord): void {
    // A paired server's terminal is that server's to record.
    if (this.stampsActivity() && !isRemoteRuntimePtyId(pty.ptyId) && isOwnerPty(pty.ptyId, pty)) {
      this.stamp(agentPaneWorkspace(pty.worktreeId, pty.connectionId))
    }
  }

  // Metadata only: clients re-list the record, and the cached git scans stay.
  notifyStamped(worktreeId: string): void {
    if (parseWorkspaceKey(worktreeId)?.type === 'folder') {
      this.host.notifyFolderWorkspaceChanged()
      return
    }
    this.host.invalidateResolvedWorktrees()
    this.host.notifyWorktreesChanged(getRepoIdFromWorktreeId(worktreeId), {
      invalidateGitScans: false
    })
  }

  // Switch point: main's sort stamps own Recent. Only a headless host (serve, orcad) stamps here: a
  // window stamps its own, and a desktop between windows (null) stays unstamped, as before.
  private stampsActivity(): boolean {
    return (
      !ORCA_SIDEBAR_INPUTS_IS_MAIN &&
      this.host.getAuthoritativeWindowId() === HEADLESS_RUNTIME_WINDOW_ID
    )
  }

  private stamp(workspace: AgentPaneWorkspace): void {
    // A WSL move freezes only this machine's projects.
    if (
      !workspace.sshHostId &&
      isWslMoveProjectBlocked(
        this.host.getStore() ?? undefined,
        wslMoveProjectRefForWorkspace(workspace.worktreeId)
      )
    ) {
      return
    }
    try {
      // Only a workspace with a record is stamped; writing would create one for a stale id.
      if (!readWorkspaceRecord<object>(this.host.getStore(), workspace)) {
        return
      }
      writeWorkspaceRecord(this.host.getStore(), workspace, { lastActivityAt: Date.now() })
      this.stampNotices.schedule(workspace.worktreeId)
    } catch (error) {
      // The terminal already started or ended; a failed stamp must not fail that.
      console.warn('[runtime] failed to record terminal activity:', error)
    }
  }
}
