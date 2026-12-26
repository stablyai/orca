import type { RuntimeSyncedLeaf } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionTerminalTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { toComparableRelaySshPtyId } from '../../../../shared/remote-runtime/ssh/ssh-pty-id'
import { toSshExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { findTerminalTabIdForLeaf } from '../../../persistence/terminal-topology/pane-ownership/terminal-topology-membership'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { SSH_PANE_RECOVERY_GRACE_MS } from '../../terminal/recovery/ssh-pane-recovery-window'
import type { PtyPane } from '../../terminal/surface/pty-pane-query'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import {
  collectRecentExpiredSshLeaseTabIdsForWorktree,
  indexRecentExpiredSshLeaseTabIdsByWorktree,
  isRecentExpiredSshLease,
  type SshRemotePtyLeaseRecord
} from './expired-ssh-lease-index'

export type ExpiredSshPaneLeasesHost = {
  getStore(): RuntimeStore | null
  getLeaves(): Iterable<Pick<RuntimeSyncedLeaf, 'tabId' | 'leafId'>>
  getPtys(): ReadonlyMap<string, RuntimePtyWorktreeRecord>
  paneOf(pty: RuntimePtyWorktreeRecord): PtyPane
}

/** SSH terminals whose lease expired recently enough that their pane can still ask for a fresh shell. */
export class ExpiredSshPaneLeases {
  constructor(private readonly host: ExpiredSshPaneLeasesHost) {}

  /** Resolve the leaf's current tab, not a lease's frozen pre-detach tabId, or recovery may duplicate/miss a moved pane. Read both host/local partitions for legacy SSH reattach records. */
  private findCurrentTabIdForLeaf(targetId: string, leafId: string): string | undefined {
    for (const leaf of this.host.getLeaves()) {
      if (leaf.leafId === leafId) {
        return leaf.tabId
      }
    }
    for (const pty of this.host.getPtys().values()) {
      const parsed = parsePaneKey(this.host.paneOf(pty).paneKey ?? '')
      if (parsed?.leafId === leafId) {
        return parsed.tabId
      }
    }
    return (
      findTerminalTabIdForLeaf(this.host.getStore()?.getWorkspaceSession?.(), leafId) ??
      findTerminalTabIdForLeaf(
        this.host.getStore()?.getWorkspaceSession?.(toSshExecutionHostId(targetId)),
        leafId
      )
    )
  }

  /**
   * Leaf is the pane's identity; the frozen tabId is only trustworthy while nothing else can say
   * where the leaf actually lives.
   */
  private resolveTabId(lease: SshRemotePtyLeaseRecord): string | undefined {
    return (
      (lease.leafId ? this.findCurrentTabIdForLeaf(lease.targetId, lease.leafId) : undefined) ??
      lease.tabId
    )
  }

  /** Index all recent eligible expired leases by worktree in one sweep so multi-worktree scans avoid O(W × L). */
  collectTabIdsByWorktree(): ReadonlyMap<string, ReadonlySet<string | undefined>> {
    return indexRecentExpiredSshLeaseTabIdsByWorktree(
      this.host.getStore()?.getSshRemotePtyLeases?.(),
      Date.now(),
      SSH_PANE_RECOVERY_GRACE_MS,
      (lease) => this.resolveTabId(lease)
    )
  }

  /** The tabs a recent eligible expired lease still names for one worktree. */
  collectTabIds(worktreeId: string): ReadonlySet<string | undefined> {
    return collectRecentExpiredSshLeaseTabIdsForWorktree(
      this.host.getStore()?.getSshRemotePtyLeases?.(),
      worktreeId,
      Date.now(),
      SSH_PANE_RECOVERY_GRACE_MS,
      (lease) => this.resolveTabId(lease)
    )
  }

  find(
    worktreeId: string,
    tabId: string,
    leafId: string | undefined,
    ptyId?: string
  ): SshRemotePtyLeaseRecord | null {
    const now = Date.now()
    return (
      this.host
        .getStore()
        ?.getSshRemotePtyLeases?.()
        .find(
          (lease) =>
            lease.worktreeId === worktreeId &&
            isRecentExpiredSshLease(lease, now, SSH_PANE_RECOVERY_GRACE_MS) &&
            this.resolveTabId(lease) === tabId &&
            // Compare normalized ids: leases store relay form while callers supply ssh:<target>@@<pty> app form.
            (ptyId === undefined ||
              lease.ptyId === toComparableRelaySshPtyId(lease.targetId, ptyId)) &&
            (leafId === undefined || lease.leafId === undefined || lease.leafId === leafId)
        ) ?? null
    )
  }

  hasPane(worktreeId: string, tab: RuntimeMobileSessionTerminalTab): boolean {
    return this.find(worktreeId, tab.parentTabId, tab.leafId) !== null
  }
}
