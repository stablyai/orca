import type {
  RetiredTerminalSurface,
  TerminalRetirementSizing
} from '../../terminal/surface/mobile-session-terminal-retirement'
import type {
  RuntimeMobileSessionRetiredTerminalSurface,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isProvenProcessExit } from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import { keepsExitedPane } from '../../terminal/lifecycle/exited-split-pane-layout-close'
import type { ExitedSplitPaneFacts } from '../../terminal/lifecycle/exited-split-pane-rule'
import {
  forgetClosedPaneOfExit,
  type ClosedPaneOfExit
} from '../../terminal/lifecycle/closed-pane-of-exited-pty'
import { retireTerminalSurfaceFromPersistence } from '../../terminal/surface/mobile-session-terminal-persistence-retirement'
import { retireTerminalSurfacesFromSnapshot } from '../../terminal/surface/mobile-session-terminal-retirement'
import { attachRetirementProofsToSnapshot } from '../../terminal/surface/mobile-session-terminal-retirement-proof'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { fenceExitClosedPane } from '../../../persistence/terminal-topology/pane-ownership/closed-pane-binding-fence'
import type { TabGroupLayoutNode } from '#shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { rowShareRef } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'

export type TerminalSurfaceRetirementsHost = {
  getStore(): RuntimeStore | null
  getSessionHostId(worktreeId: string): WorkspaceSessionPartitionId | null
  getTerminalHandle(ptyId: string): string | undefined
  getSnapshots(): Map<string, RuntimeMobileSessionTabsSnapshot>
  getTopologyRevisions(): Map<string, number>
  storeSnapshot(worktreeId: string, snapshot: RuntimeMobileSessionTabsSnapshot): void
  notifyTabsChanged(worktreeId: string): void
  notePaneExited(paneKey: string, exitCode: number, ptyId: string): void
}

/** Takes an exited terminal's panes out of saved layouts and session tab lists. */
export class TerminalSurfaceRetirements {
  constructor(private readonly host: TerminalSurfaceRetirementsHost) {}

  /** Retire in the owning host partition; local writes strand SSH ghosts and alter foreign epochs. accepted=held surface, unpersisted=absent/refused partition, kept=main-retained exited pane. Remove closedPane in the same write. */
  private stage(
    sizing: TerminalRetirementSizing,
    retiredSurfaces: readonly RetiredTerminalSurface[],
    exit?: ExitedSplitPaneFacts,
    closedPane?: ClosedPaneOfExit
  ): {
    accepted: RetiredTerminalSurface[]
    unpersisted: RetiredTerminalSurface[]
    kept: RetiredTerminalSurface[]
  } {
    const accepted: RetiredTerminalSurface[] = []
    const unpersisted: RetiredTerminalSurface[] = []
    const kept: RetiredTerminalSurface[] = []
    // One exit can retire several groups. Size all removals from the same tree as the published snapshot.
    const originals =
      sizing.equalizeGroups && retiredSurfaces.length > 1
        ? new Map<string, TabGroupLayoutNode>()
        : null
    for (const surface of retiredSurfaces) {
      const hostId = this.host.getSessionHostId(surface.worktreeId) ?? LOCAL_EXECUTION_HOST_ID
      const current = this.host.getStore()?.getWorkspaceSession(hostId)
      if (!current) {
        unpersisted.push(surface)
        continue
      }
      // Main retains exited panes matching window retention rules; retire all others normally.
      if (
        exit &&
        parseExecutionHostId(hostId)?.kind !== 'runtime' &&
        keepsExitedPane(current, surface, exit)
      ) {
        kept.push(surface)
        if (isProvenProcessExit(exit.exitCode)) {
          this.host.notePaneExited(
            `${surface.parentTabId}:${surface.leafId}`,
            exit.exitCode,
            surface.ptyId
          )
        }
        continue
      }
      const retire = (session: WorkspaceSessionState): WorkspaceSessionState => {
        const layout = session.tabGroupLayouts?.[surface.worktreeId]
        if (originals && layout && !originals.has(surface.worktreeId)) {
          originals.set(surface.worktreeId, layout)
        }
        const retired = retireTerminalSurfaceFromPersistence(
          session,
          surface,
          sizing,
          originals?.get(surface.worktreeId)
        )
        return retired !== session &&
          closedPane?.paneKey === `${surface.parentTabId}:${surface.leafId}`
          ? forgetClosedPaneOfExit(retired, closedPane)
          : retired
      }
      // The write touches only this workspace and the row's records.
      const written = {
        workspaces: new Set([surface.worktreeId]),
        refs: new Set([rowShareRef(surface.parentTabId)])
      }
      try {
        if (
          !this.host
            .getStore()!
            .parts.sessionSnapshots.retireTerminalSurfaceRows(retire, written, hostId)
        ) {
          continue
        }
        accepted.push(surface)
        if (exit) {
          fenceExitClosedPane(`${surface.parentTabId}:${surface.leafId}`)
        }
      } catch (error) {
        // The process is gone even when quit/maintenance prevents profile writes.
        console.error('[runtime] could not stage terminal retirement:', error)
        unpersisted.push(surface)
      }
    }
    return { accepted, unpersisted, kept }
  }

  // No rollback: failed writes retry retirement later, but the process is already gone.
  private async persistStaged(): Promise<void> {
    const store = this.host.getStore()
    if (!store) {
      return
    }
    try {
      // Write only if dirty; earlier/concurrent exits may already have persisted retirement.
      // The staged writes published their own workspaces; this only makes them durable.
      await store.runDurableMutation(() => ({
        value: undefined,
        persist: 'if-dirty',
        writtenHostIds: []
      }))
    } catch (error) {
      console.error('[runtime] terminal retirement is not yet durable:', error)
    }
  }

  // Retire synchronously before stream end prompts client reactivation.
  retireForPty(
    ptyId: string,
    incarnationId: string,
    exactSurfaces: readonly Pick<RetiredTerminalSurface, 'worktreeId' | 'parentTabId' | 'leafId'>[],
    exit?: ExitedSplitPaneFacts,
    closedPane?: ClosedPaneOfExit
  ): Promise<void> | undefined {
    const terminalHandle = this.host.getTerminalHandle(ptyId)
    const retiredSurfaceByKey = new Map<string, RetiredTerminalSurface>()
    for (const surface of exactSurfaces) {
      retiredSurfaceByKey.set(`${surface.worktreeId}\0${surface.parentTabId}\0${surface.leafId}`, {
        ...surface,
        ptyId,
        incarnationId
      })
    }
    for (const [worktreeId, snapshot] of this.host.getSnapshots()) {
      const retired = retireTerminalSurfacesFromSnapshot({
        snapshot,
        ptyId,
        exactSurfaces: exactSurfaces.filter((surface) => surface.worktreeId === worktreeId),
        exactOnly: exactSurfaces.length > 0
      })
      if (!retired) {
        continue
      }
      for (const surface of retired.retired) {
        retiredSurfaceByKey.set(
          `${surface.worktreeId}\0${surface.parentTabId}\0${surface.leafId}`,
          { ...surface, incarnationId }
        )
      }
    }
    const retiredSurfaces = [...retiredSurfaceByKey.values()]
    if (retiredSurfaces.length === 0) {
      return undefined
    }
    const settings = this.host.getStore()?.getSettings()
    const sizing = {
      equalize: settings?.terminalEqualizeSplits !== false,
      equalizeGroups: settings?.experimentalEqualizeWorkspaceSplits === true
    }
    const staged = this.stage(sizing, retiredSurfaces, exit, closedPane)
    for (const surface of staged.unpersisted) {
      const repoId = getRepoIdFromWorktreeId(surface.worktreeId)
      this.host
        .getTopologyRevisions()
        .set(repoId, (this.host.getTopologyRevisions().get(repoId) ?? 0) + 1)
    }
    // One repo epoch may cover many exits; preserve surfaces rebound to other PTYs/incarnations.
    const removableRetiredSurfaces = [...staged.accepted, ...staged.unpersisted]
    if (removableRetiredSurfaces.length > 0) {
      console.info(
        `[runtime] exit of pty ${ptyId} retires ${removableRetiredSurfaces.length} terminal surface(s) (${staged.kept.length} kept):`,
        removableRetiredSurfaces.map(
          (surface) => `${surface.worktreeId} ${surface.parentTabId}:${surface.leafId}`
        )
      )
    }
    for (const [worktreeId, snapshot] of this.host.getSnapshots()) {
      // Exit itself attests retirement even if the renderer already removed persistence; withholding proof strands mirrors on quiet workspaces.
      const retirementProofs = terminalHandle
        ? retiredSurfaces
            .filter(
              (surface) => surface.worktreeId === worktreeId && !staged.kept.includes(surface)
            )
            .map((surface) => ({
              parentTabId: surface.parentTabId,
              leafId: surface.leafId,
              ptyId: surface.ptyId,
              terminal: terminalHandle,
              incarnationId
            }))
        : []
      const removableSurfaces = removableRetiredSurfaces.filter(
        (surface) => surface.worktreeId === worktreeId
      )
      const retired =
        removableSurfaces.length > 0
          ? retireTerminalSurfacesFromSnapshot({
              snapshot,
              ptyId,
              ...sizing,
              exactSurfaces: removableSurfaces,
              // Discover broadly by PTY id but publish removals only for retired session surfaces.
              exactOnly: true,
              ...(retirementProofs.length > 0 ? { retirementProofs } : {})
            })
          : null
      if (retired) {
        this.host.storeSnapshot(worktreeId, retired.snapshot)
        this.host.notifyTabsChanged(worktreeId)
        continue
      }
      this.publishProofs(worktreeId, retirementProofs)
    }
    return staged.accepted.length > 0 ? this.persistStaged() : undefined
  }

  /** Ships durable retirement proofs on their own frame when no surface removal carries them. */
  private publishProofs(
    worktreeId: string,
    proofs: readonly RuntimeMobileSessionRetiredTerminalSurface[]
  ): void {
    const snapshot = this.host.getSnapshots().get(worktreeId)
    if (!snapshot) {
      return
    }
    const next = attachRetirementProofsToSnapshot(snapshot, proofs)
    if (!next) {
      return
    }
    this.host.storeSnapshot(worktreeId, next)
    this.host.notifyTabsChanged(worktreeId)
  }
}
