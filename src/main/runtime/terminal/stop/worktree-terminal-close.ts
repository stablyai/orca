import { cleanupGate, cleanupTarget } from '../../../workspaces/removal/cleanup-gate'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimePtyWorktreeRecord, PtyList } from '../records/runtime-terminal-state-records'
import type { WorktreeTerminalLeases } from './worktree-terminal-leases'
import type { PtyLivenessVerdict } from '#shared/terminal/pty/lifecycle/pty-liveness-verdict'
import {
  commitRuntimeSessionEdit,
  type ReadyGraphWorkspaces,
  type WorktreeTerminalStops
} from './worktree-terminal-stop'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSessionPartitionId } from '#shared/workspace-session/teammate-homes-session-partition'
import type { RuntimeWorktreeTerminalCloseResult } from '#shared/terminal/runtime/runtime-terminal-contracts'
import { listSleepWorkspaceId } from './worktree-terminal-sleep-key'
import { collectWorktreePtyIds } from './worktree-pty-collection'
import { summarizeWorktreePtyStopVerdict } from '../../workspaces/removal/worktree-pty-stop-verdict'
import { isSshOwnedPtyId } from '../../session-lifecycle/projection/runtime-owned-pty-id'
import { clearClosedWorktreeResumeRecords } from './worktree-sleep-resume-records'

export type WorktreeTerminalCloseHost = {
  getStore(): RuntimeStore | null
  getPtys(): ReadonlyMap<string, RuntimePtyWorktreeRecord>
  boundLeaves(): Iterable<{ worktreeId: string; ptyId: string | null }>
  /** Whether main still binds the terminal to a pane. */
  holdsTerminal(ptyId: string): boolean
  getPtyLivenessVerdict(ptyId: string): PtyLivenessVerdict | null
  getWorkspaceSessionHostIdForWorktree(worktreeId: string): WorkspaceSessionPartitionId
  listSessionTabs(worktreeId: string): Promise<Pick<RuntimeMobileSessionTabsResult, 'tabs'>>
  closeWorktreeTabsOwingPtyStops(worktreeId: string, tabIds: readonly string[]): Promise<number>
}
/** Closes a worktree's terminal tabs for good: retires the tabs, stops what is left and drops its resume records. */
export class WorktreeTerminalClose {
  constructor(
    private readonly host: WorktreeTerminalCloseHost,
    private readonly workspaces: ReadyGraphWorkspaces,
    private readonly leases: WorktreeTerminalLeases,
    private readonly stops: WorktreeTerminalStops
  ) {}

  /** `list`: whose terminals. Closes that list's tabs (a teammate's own workspace's for theirs), then
   *  stops what is left and drops its resume records. */
  async close(
    worktreeSelector: string,
    { list = 'host', recheckCleanup }: { list?: PtyList; recheckCleanup?: () => Promise<void> } = {}
  ): Promise<RuntimeWorktreeTerminalCloseResult> {
    const graphEpoch = this.workspaces.captureReadyGraphEpoch()
    const worktree = await this.workspaces.resolveWorkspaceSelector(worktreeSelector)
    this.workspaces.assertStableReadyGraph(graphEpoch)
    const hostFence = this.stops.hostFenceOf(worktree)

    const target = cleanupTarget(worktree.id, worktree.hostId, worktree.instanceId, worktree.path)
    const leave = recheckCleanup ? undefined : cleanupGate.admit(target)
    try {
      return await this.leases.run(worktree.id, async () => {
        // A teammate's list's records are saved under their own workspace, in the teammates' partition.
        const listWorkspaceId = listSleepWorkspaceId(worktree.id, list)
        // Clearing a rotated partition can reroute ownership; retain the session host that held tabs when close began.
        const sessionHostId = this.host.getWorkspaceSessionHostIdForWorktree(listWorkspaceId)
        const listTabs = await this.host.listSessionTabs(listWorkspaceId)
        const targetPtyIds = collectWorktreePtyIds(
          this.host.boundLeaves(),
          this.host.getPtys(),
          worktree.id,
          hostFence,
          list,
          true
        )
        // Main-bound terminals can survive inventory gaps; only certified exits count them stopped.
        const mainBound = new Set(
          [...targetPtyIds].filter((ptyId) => this.host.holdsTerminal(ptyId))
        )
        const parentTabIds = [
          ...new Set(
            listTabs.tabs.flatMap((tab) => (tab.type === 'terminal' ? [tab.parentTabId] : []))
          )
        ]
        if (recheckCleanup) {
          await recheckCleanup()
          if (
            [...mainBound].some(
              (ptyId) => this.host.getPtyLivenessVerdict(ptyId)?.status !== 'exited'
            )
          ) {
            throw new Error('Terminal state changed during cleanup.')
          }
        }
        const closed = await this.host.closeWorktreeTabsOwingPtyStops(listWorkspaceId, parentTabIds)
        await this.clearResumeRecords(listWorkspaceId, sessionHostId, parentTabIds)
        const { stopped } = await this.stops.stop(`id:${worktree.id}`, {
          list,
          resolvedWorktreeId: worktree.id,
          ...hostFence
        })
        const ptyStop = summarizeWorktreePtyStopVerdict(
          targetPtyIds,
          (ptyId) => this.host.getPtyLivenessVerdict(ptyId),
          (ptyId) =>
            this.host.getPtys().get(ptyId)?.connected === true ||
            mainBound.has(ptyId) ||
            (isSshOwnedPtyId(ptyId) && this.host.getPtys().has(ptyId))
        )
        return {
          closed,
          stopped,
          retiredSurfaces: true,
          ...ptyStop
        }
      })
    } finally {
      leave?.()
    }
  }

  private async clearResumeRecords(
    worktreeId: string,
    hostId: WorkspaceSessionPartitionId,
    closedTabIds: readonly string[]
  ): Promise<void> {
    await commitRuntimeSessionEdit(this.host.getStore, hostId, (session) =>
      clearClosedWorktreeResumeRecords(session, worktreeId, closedTabIds)
    )
  }
}
