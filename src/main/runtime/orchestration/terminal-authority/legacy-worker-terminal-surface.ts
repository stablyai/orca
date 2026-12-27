import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type {
  RuntimeTerminalOrphanAdoptionRequest,
  RuntimeTerminalOrphanAdoptionResult
} from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { PtyControllerInventory } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import { resolveTerminalSessionWorktreeId } from '../../workspaces/catalog/runtime-worktree-path-identity'
import type {
  LegacyWorkerRecoveryCandidate,
  TerminalWorkspaceLaunchScope
} from './structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import { getLatestPtyTitle } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'
import type { TerminalIdentitySource } from '../../terminal/identity/terminal-identity-source'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { LegacyWorkerTerminalRecoveryPlan } from './release/orchestration-legacy-worker-terminal-recovery'
import { retireTerminalSurfacesFromSnapshot } from '../../terminal/surface/mobile-session-terminal-retirement'

export type LegacyWorkerTerminalRollbackHost = {
  terminals: TerminalIdentitySource
  leafKeyOf(tabId: string, leafId: string): string
  paneKeyOf(pty: RuntimePtyWorktreeRecord): string | null
  rebuildLeafPtyIndex(): void
  getMobileTabs(worktreeId: string): RuntimeMobileSessionTabsSnapshot | undefined
  storeMobileTabs(worktreeId: string, snapshot: RuntimeMobileSessionTabsSnapshot): void
  notifyMobileTabsChanged(worktreeId: string): void
  noteProcessEnded(paneKey: string): void
  getNotifier(): RuntimeNotifier | null
}

/** Takes back the pane of a legacy worker terminal that a failed recovery had shown. */
export class LegacyWorkerTerminalRollback {
  constructor(private readonly host: LegacyWorkerTerminalRollbackHost) {}

  rollback(candidate: LegacyWorkerTerminalRecoveryPlan['candidates'][number]): void {
    const { terminals } = this.host
    const snapshot = this.host.getMobileTabs(candidate.worktreeId)
    if (snapshot) {
      const retired = retireTerminalSurfacesFromSnapshot({
        snapshot,
        ptyId: candidate.ptyId,
        exactSurfaces: [{ parentTabId: candidate.tabId, leafId: candidate.leafId }],
        exactOnly: true
      })
      if (retired) {
        this.host.storeMobileTabs(candidate.worktreeId, retired.snapshot)
        this.host.notifyMobileTabsChanged(candidate.worktreeId)
      }
    }

    const leafKey = this.host.leafKeyOf(candidate.tabId, candidate.leafId)
    const leaf = terminals.leaves.get(leafKey)
    if (
      leaf?.ptyId === candidate.ptyId &&
      worktreeIdsEqual(leaf.worktreeId, candidate.worktreeId)
    ) {
      terminals.removeLeaf(leafKey)
      const surfaceHandle = terminals.leafHandles.get(leafKey)
      terminals.unbindLeaf(leafKey)
      const handleRecord = surfaceHandle ? terminals.handles.get(surfaceHandle) : undefined
      if (
        surfaceHandle &&
        handleRecord?.tabId === candidate.tabId &&
        handleRecord.leafId === candidate.leafId &&
        handleRecord.ptyId === candidate.ptyId
      ) {
        terminals.removeHandle(surfaceHandle)
      }
      this.host.rebuildLeafPtyIndex()
      if (![...terminals.leaves.values()].some((entry) => entry.tabId === candidate.tabId)) {
        terminals.removeTab(candidate.tabId)
      }
    }
    // Why: an exit this run never saw leaves the pane's restored hook row holding the conversation;
    // a newer terminal already in the pane owns that row.
    const paneTakenOver =
      (leaf?.ptyId && leaf.ptyId !== candidate.ptyId) ||
      [...terminals.ptys.values()].some(
        (other) =>
          other.ptyId !== candidate.ptyId && this.host.paneKeyOf(other) === candidate.paneKey
      )
    if (!paneTakenOver) {
      this.host.noteProcessEnded(candidate.paneKey)
    }
    this.host
      .getNotifier()
      ?.resolveLegacyWorkerTerminalRecovery?.(candidate.paneKey, 'rolled_back', candidate.ptyId)
  }
}

export type LegacyWorkerTerminalAdoptionHost = {
  getSavedSession(worktreeId: string): WorkspaceSessionState | null
  getTopologyRevision(worktreeId: string): number
  adoptOrphans(
    request: RuntimeTerminalOrphanAdoptionRequest,
    workspace: TerminalWorkspaceLaunchScope,
    inventory: PtyControllerInventory
  ): Promise<RuntimeTerminalOrphanAdoptionResult>
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getDisplayRecord(pty: RuntimePtyWorktreeRecord): RuntimePtyWorktreeRecord
  getNotifier(): RuntimeNotifier | null
}

/** Gives a legacy worker's surviving terminal its pane back, and shows it in the window. */
export class LegacyWorkerTerminalAdoption {
  constructor(private readonly host: LegacyWorkerTerminalAdoptionHost) {}

  activationOf(worktreeId: string): {
    activeTabId?: string
    activeGroupId?: string
  } {
    const session = this.host.getSavedSession(worktreeId)
    const sessionWorktreeId = session ? resolveTerminalSessionWorktreeId(session, worktreeId) : null
    return {
      ...(sessionWorktreeId && session?.activeTabIdByWorktree?.[sessionWorktreeId]
        ? { activeTabId: session.activeTabIdByWorktree[sessionWorktreeId] }
        : {}),
      ...(sessionWorktreeId && session?.activeGroupIdByWorktree?.[sessionWorktreeId]
        ? { activeGroupId: session.activeGroupIdByWorktree[sessionWorktreeId] }
        : {})
    }
  }

  async adopt(
    candidate: LegacyWorkerRecoveryCandidate,
    workspace: TerminalWorkspaceLaunchScope,
    inventory: PtyControllerInventory,
    activation: { activeTabId?: string; activeGroupId?: string }
  ): Promise<void> {
    await this.host.adoptOrphans(
      {
        worktree: `id:${candidate.worktreeId}`,
        expectedTopologyRevision: this.host.getTopologyRevision(candidate.worktreeId),
        ...activation,
        claims: [
          {
            terminal: candidate.terminalHandle,
            ptyId: candidate.ptyId,
            incarnationId: candidate.incarnationId,
            tabId: candidate.tabId,
            leafId: candidate.leafId
          }
        ]
      },
      workspace,
      inventory
    )
  }

  async reveal(candidate: LegacyWorkerRecoveryCandidate): Promise<boolean | null> {
    const pty = this.host.getPty(candidate.ptyId)
    const notifier = this.host.getNotifier()
    if (!pty || !notifier?.revealTerminalSession) {
      return null
    }
    const reveal = await notifier.revealTerminalSession(candidate.worktreeId, {
      ptyId: candidate.ptyId,
      title: getLatestPtyTitle(this.host.getDisplayRecord(pty)) ?? pty.controllerTitle,
      activate: false,
      presentation: 'background',
      tabId: candidate.tabId,
      leafId: candidate.leafId,
      focus: false,
      expectedProcessIdentity: {
        terminalHandle: candidate.terminalHandle,
        incarnationId: candidate.incarnationId
      }
    })
    const identity = reveal?.identity
    return Boolean(
      identity &&
      worktreeIdsEqual(identity.worktreeId, candidate.worktreeId) &&
      identity.tabId === candidate.tabId &&
      identity.leafId === candidate.leafId &&
      identity.ptyId === candidate.ptyId
    )
  }
}
