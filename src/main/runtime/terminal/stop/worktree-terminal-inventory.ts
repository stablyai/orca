import {
  type RuntimePtyWorktreeRecord,
  type RuntimeLeafRecord,
  type PtyList,
  ptyFiledIn,
  ptyInList
} from '../records/runtime-terminal-state-records'
import type { PtyLivenessVerdict } from '#shared/terminal/pty/lifecycle/pty-liveness-verdict'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import {
  type WorktreePtyHostFence,
  worktreePtyBelongsToHost
} from '../../workspaces/removal/worktree-pty-host-fence'
import { worktreeIdsEqual } from '#shared/worktree/id'

export type WorktreeTerminalInventoryHost = {
  getPtys(): ReadonlyMap<string, RuntimePtyWorktreeRecord>
  getLeaves(): ReadonlyMap<string, RuntimeLeafRecord>
  /** Whether main still binds the terminal to a pane. */
  holdsTerminal(ptyId: string): boolean
  getPtyLivenessVerdict(ptyId: string): PtyLivenessVerdict | null
  getResolvedWorktreeMap(): Promise<Map<string, ResolvedWorktree>>
  refreshPtyRecords(
    worktrees: ResolvedWorktree[],
    targetWorktreeId?: string | null,
    deadline?: number
  ): Promise<Set<string> | null>
}
/** Which of a worktree's terminals run now, by the host's own records or a fresh provider listing. */
export class WorktreeTerminalInventory {
  constructor(private readonly host: WorktreeTerminalInventoryHost) {}

  async resolvedWorktrees(): Promise<ResolvedWorktree[]> {
    return [...(await this.host.getResolvedWorktreeMap()).values()]
  }

  /** Lists the provider's terminals again; null when it could not be read. */
  refresh(
    ...args: Parameters<WorktreeTerminalInventoryHost['refreshPtyRecords']>
  ): Promise<Set<string> | null> {
    return this.host.refreshPtyRecords(...args)
  }

  /** A workspace's live terminals in one list (`ptyInList`). With `hostFence`, only that host's copy:
   *  a same-id twin's PTYs are another host's. */
  livePtyIds(
    worktreeId: string,
    list: PtyList | 'every',
    freshPtyIds?: ReadonlySet<string>,
    hostFence?: WorktreePtyHostFence
  ): Set<string> {
    const ptyIds = new Set<string>()
    for (const leaf of this.host.getLeaves().values()) {
      if (
        worktreeIdsEqual(leaf.worktreeId, worktreeId) &&
        leaf.connected &&
        leaf.ptyId &&
        (!freshPtyIds || freshPtyIds.has(leaf.ptyId))
      ) {
        ptyIds.add(leaf.ptyId)
      }
    }
    for (const pty of this.host.getPtys().values()) {
      if (
        ptyFiledIn(pty.worktreeId, worktreeId, list) &&
        pty.connected &&
        (!freshPtyIds || freshPtyIds.has(pty.ptyId))
      ) {
        ptyIds.add(pty.ptyId)
      }
    }
    // Main-bound terminals can survive listing gaps; only certified exits or fresh inventory remove them.
    for (const pty of this.host.getPtys().values()) {
      if (
        ptyFiledIn(pty.worktreeId, worktreeId, list) &&
        this.host.holdsTerminal(pty.ptyId) &&
        this.host.getPtyLivenessVerdict(pty.ptyId)?.status !== 'exited' &&
        (!freshPtyIds || freshPtyIds.has(pty.ptyId))
      ) {
        ptyIds.add(pty.ptyId)
      }
    }
    for (const ptyId of ptyIds) {
      const pty = this.host.getPtys().get(ptyId)
      if (
        !ptyInList(pty, list) ||
        (hostFence && !worktreePtyBelongsToHost(ptyId, pty?.connectionId, hostFence))
      ) {
        ptyIds.delete(ptyId)
      }
    }
    return ptyIds
  }
}
