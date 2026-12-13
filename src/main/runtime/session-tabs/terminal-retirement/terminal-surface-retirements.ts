import type { OrcaRuntimeWithBindPtyIncarnationHandle as BindPtyIncarnationHandleMethods } from '../../terminal/identity/terminal-handle-bindings'
import { OrcaRuntimeWithTouchMobileSessionTabsForWorktree } from '../restoration/mobile-session-membership'
import type { RetiredTerminalSurface } from '../../terminal/surface/mobile-session-terminal-retirement'
import type { RuntimeMobileSessionRetiredTerminalSurface } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { keepsExitedPane } from '../../terminal/lifecycle/exited-split-pane-layout-close'
import {
  persistenceHasTerminalSurface,
  type ExitedSplitPaneFacts
} from '../../terminal/lifecycle/exited-split-pane-rule'
import {
  forgetClosedPaneOfExit,
  type ClosedPaneOfExit
} from '../../terminal/lifecycle/closed-pane-of-exited-pty'
import { retireTerminalSurfaceFromPersistence } from '../../terminal/surface/mobile-session-terminal-persistence-retirement'
import { retireTerminalSurfacesFromSnapshot } from '../../terminal/surface/mobile-session-terminal-retirement'
import { attachRetirementProofsToSnapshot } from '../../terminal/surface/mobile-session-terminal-retirement-proof'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { fenceExitClosedPane } from '../../../persistence/terminal-topology/pane-ownership/closed-pane-binding-fence'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { rowShareRef } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import type { TerminalExitCause } from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import {
  recordTerminalProcessExitCloseAttribution,
  resolveExitedPtyTerminalHandle
} from '../../rpc/terminal/terminal-close-attribution'

export abstract class OrcaRuntimeWithPersistTerminalSurfaceRetirements extends OrcaRuntimeWithTouchMobileSessionTabsForWorktree {
  protected abstract findHandleForPtyRecord(
    ...args: Parameters<BindPtyIncarnationHandleMethods['findHandleForPtyRecord']>
  ): ReturnType<BindPtyIncarnationHandleMethods['findHandleForPtyRecord']>

  /** Retire in the owning host partition; local writes strand SSH ghosts and alter foreign epochs. accepted=held surface, unpersisted=absent/refused partition, kept=main-retained exited pane. Remove closedPane in the same write. */
  protected stageTerminalSurfaceRetirements(
    retiredSurfaces: readonly RetiredTerminalSurface[],
    exit?: ExitedSplitPaneFacts,
    closedPane?: ClosedPaneOfExit
  ): {
    accepted: RetiredTerminalSurface[]
    removed: RetiredTerminalSurface[]
    unpersisted: RetiredTerminalSurface[]
    kept: RetiredTerminalSurface[]
  } {
    const accepted: RetiredTerminalSurface[] = []
    const removed: RetiredTerminalSurface[] = []
    const unpersisted: RetiredTerminalSurface[] = []
    const kept: RetiredTerminalSurface[] = []
    for (const surface of retiredSurfaces) {
      const hostId =
        this.tryGetWorkspaceSessionHostIdForWorktree(surface.worktreeId) ?? LOCAL_EXECUTION_HOST_ID
      const current = this.store?.getWorkspaceSession?.(hostId)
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
        continue
      }
      let removedFromPersistence = false
      const retire = (session: WorkspaceSessionState): WorkspaceSessionState => {
        const retired = retireTerminalSurfaceFromPersistence(session, surface)
        removedFromPersistence =
          retired !== session &&
          persistenceHasTerminalSurface(session, surface) &&
          !persistenceHasTerminalSurface(retired, surface)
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
        // The existing catch handles a missing store setter.
        if (!this.store!.retireTerminalSurfaceRows!(retire, written, hostId)) {
          continue
        }
        accepted.push(surface)
        if (removedFromPersistence) {
          removed.push(surface)
        }
        if (exit) {
          fenceExitClosedPane(`${surface.parentTabId}:${surface.leafId}`)
        }
      } catch (error) {
        // The process is gone even when quit/maintenance prevents profile writes.
        console.error('[runtime] could not stage terminal retirement:', error)
        unpersisted.push(surface)
      }
    }
    return { accepted, removed, unpersisted, kept }
  }

  // No rollback: failed writes retry retirement later, but the process is already gone.
  protected async persistStagedTerminalSurfaceRetirements(): Promise<void> {
    if (!this.store?.runDurableMutation) {
      return
    }
    try {
      // Write only if dirty; earlier/concurrent exits may already have persisted retirement.
      // The staged writes published their own workspaces; this only makes them durable.
      await this.store.runDurableMutation(() => ({
        value: undefined,
        persist: 'if-dirty',
        writtenHostIds: []
      }))
    } catch (error) {
      console.error('[runtime] terminal retirement is not yet durable:', error)
    }
  }

  // Retire synchronously before stream end prompts client reactivation.
  protected retireMobileSessionSurfacesForPty(
    ptyId: string,
    incarnationId: string,
    exactSurfaces: readonly Pick<RetiredTerminalSurface, 'worktreeId' | 'parentTabId' | 'leafId'>[],
    exit?: ExitedSplitPaneFacts,
    closedPane?: ClosedPaneOfExit,
    closeAttribution?: {
      exitCode: number
      exitCause: TerminalExitCause
    }
  ): Promise<void> | undefined {
    const terminalHandle =
      this.handleByPtyId.get(ptyId) ?? this.findHandleForPtyRecord(ptyId) ?? undefined
    const retiredSurfaceByKey = new Map<string, RetiredTerminalSurface>()
    for (const surface of exactSurfaces) {
      retiredSurfaceByKey.set(`${surface.worktreeId}\0${surface.parentTabId}\0${surface.leafId}`, {
        ...surface,
        ptyId,
        incarnationId
      })
    }
    for (const [worktreeId, snapshot] of this.mobileSessionTabsByWorktree) {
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
    const staged = this.stageTerminalSurfaceRetirements(retiredSurfaces, exit, closedPane)
    const closedSurfaces = retiredSurfaces.filter((surface) => !staged.kept.includes(surface))
    const actuallyRemovedByKey = new Map<string, RetiredTerminalSurface>(
      staged.removed.map((surface) => [
        `${surface.worktreeId}\0${surface.parentTabId}\0${surface.leafId}`,
        surface
      ])
    )
    const unpersistedKeys = new Set(
      staged.unpersisted.map(
        (surface) => `${surface.worktreeId}\0${surface.parentTabId}\0${surface.leafId}`
      )
    )
    for (const surface of staged.unpersisted) {
      const repoId = getRepoIdFromWorktreeId(surface.worktreeId)
      this.terminalTopologyRevisionByRepoId.set(
        repoId,
        (this.terminalTopologyRevisionByRepoId.get(repoId) ?? 0) + 1
      )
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
    for (const [worktreeId, snapshot] of this.mobileSessionTabsByWorktree) {
      // Exit itself attests retirement even if the renderer already removed persistence; withholding proof strands mirrors on quiet workspaces.
      const retirementProofs = terminalHandle
        ? closedSurfaces
            .filter((surface) => surface.worktreeId === worktreeId)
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
              exactSurfaces: removableSurfaces,
              // Discover broadly by PTY id but publish removals only for retired session surfaces.
              exactOnly: true,
              ...(retirementProofs.length > 0 ? { retirementProofs } : {})
            })
          : null
      if (retired) {
        this.storeMobileSessionSnapshot(worktreeId, retired.snapshot)
        this.notifyMobileSessionTabsChanged(worktreeId)
        for (const surface of retired.retired) {
          const key = `${surface.worktreeId}\0${surface.parentTabId}\0${surface.leafId}`
          if (!unpersistedKeys.has(key)) {
            actuallyRemovedByKey.set(key, surface)
          }
        }
        continue
      }
      this.publishRetiredTerminalSurfaceProofs(worktreeId, retirementProofs)
    }
    if (closeAttribution && actuallyRemovedByKey.size > 0) {
      const actuallyRemoved = [...actuallyRemovedByKey.values()]
      recordTerminalProcessExitCloseAttribution({
        runtimeId: this.getRuntimeId(),
        ptyId,
        terminal: resolveExitedPtyTerminalHandle({
          runtimeId: this.runtimeId,
          ptyId,
          incarnationId,
          removedSurfaces: actuallyRemoved,
          handles: this.handles,
          handleByPtyId: this.handleByPtyId,
          handleByPtyIncarnation: this.handleByPtyIncarnation,
          handleByLeafKey: this.handleByLeafKey,
          leaves: this.leaves,
          findHandleForPtyRecord: (id) => this.findHandleForPtyRecord(id),
          getLeafKey: (tabId, leafId) => this.getLeafKey(tabId, leafId)
        }),
        tabId: actuallyRemoved[0].parentTabId,
        worktreeId: actuallyRemoved[0].worktreeId,
        exitCode: closeAttribution.exitCode,
        exitCause: closeAttribution.exitCause,
        retiredSurfaces: actuallyRemoved.length
      })
    }
    return staged.accepted.length > 0 ? this.persistStagedTerminalSurfaceRetirements() : undefined
  }

  /** Ships durable retirement proofs on their own frame when no surface removal carries them. */
  protected publishRetiredTerminalSurfaceProofs(
    worktreeId: string,
    proofs: readonly RuntimeMobileSessionRetiredTerminalSurface[]
  ): void {
    const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    if (!snapshot) {
      return
    }
    const next = attachRetirementProofsToSnapshot(snapshot, proofs)
    if (!next) {
      return
    }
    this.storeMobileSessionSnapshot(worktreeId, next)
    this.notifyMobileSessionTabsChanged(worktreeId)
  }
}
