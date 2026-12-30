import type { RuntimeSyncedLeaf } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  isProvenProcessExit,
  UNVERIFIED_PROCESS_EXIT_CODE
} from '#shared/terminal/pty/lifecycle/terminal-exit-cause'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../terminal/records/runtime-terminal-state-records'
import type { WindowGraphDeps } from './window-graph-contract'
import type { MainOwnershipWatch } from './main-ownership-watch'
import {
  buildNonMainLeafPtyRecordUpdate,
  type StaleWindowGraphLeavesContext
} from './window-graph-stale-leaves'

type DepartedLeafHost = Pick<
  StaleWindowGraphLeavesContext,
  | 'markPtyColdParked'
  | 'getIncarnationHandle'
  | 'getHandleByPtyId'
  | 'getHandleByLeafKey'
  | 'unbindLeaf'
  | 'invalidateLeafHandle'
>

/** The terminals behind a graph's panes: whether each runs, and what the graph changes about it. */
export class GraphLeafTerminals {
  constructor(
    private readonly deps: Pick<WindowGraphDeps, 'records' | 'ptyHost' | 'mail' | 'registry'>
  ) {}

  // Remounts briefly clear ptyId; retain the live handle paired clients still use (#23759).
  isRemountingLivePty(ptyId: string, incomingPtyIds: ReadonlySet<string | null>): boolean {
    return (
      !incomingPtyIds.has(ptyId) &&
      this.deps.records.leafPtyAbsence.controllerKnowsPtyIsLive(ptyId) &&
      !this.hasExited(ptyId)
    )
  }

  /** Main-owned panes do not prove liveness or override certified exits; terminal records decide. */
  isConnected(ptyId: string | null, mainDecides: boolean): boolean {
    if (ptyId === null || this.hasExited(ptyId)) {
      return false
    }
    return !mainDecides || this.deps.records.ptysById.get(ptyId)?.connected === true
  }

  noteParked(leaf: RuntimeSyncedLeaf): void {
    if (!leaf.ptyId) {
      return
    }
    if (leaf.parked) {
      this.markColdParked(leaf.ptyId)
    } else {
      this.clearColdParked(leaf.ptyId)
    }
  }

  markColdParked(ptyId: string): void {
    this.deps.mail.orchestrationMailboxPointerDelivery.markPtyColdParked(ptyId)
  }

  clearColdParked(ptyId: string): void {
    this.deps.mail.orchestrationMailboxPointerDelivery.clearPtyColdParked(ptyId)
  }

  /** What deciding the handle of a pane that left the graph reads and changes. */
  departedLeafHost(): DepartedLeafHost {
    const { records } = this.deps
    return {
      markPtyColdParked: (ptyId) =>
        // Nothing clears a mark after the exit, so only a terminal that may still run gets one.
        this.hasExited(ptyId) ? this.clearColdParked(ptyId) : this.markColdParked(ptyId),
      getIncarnationHandle: (ptyId) => records.handleByPtyIncarnation.get(ptyId),
      getHandleByPtyId: (ptyId) => records.handleByPtyId.get(ptyId),
      getHandleByLeafKey: (leafKey) => records.handleByLeafKey.get(leafKey),
      unbindLeaf: (leafKey) => records.terminalIdentity.unbindLeaf(leafKey),
      invalidateLeafHandle: (leafKey) => records.terminalHandleRetirement.retireLeaf(leafKey)
    }
  }

  /** Records a running terminal under the workspace its window shows it in, which can move the workspace. */
  recordShown(
    leaf: RuntimeSyncedLeaf,
    ptyId: string,
    existing: RuntimeLeafRecord | undefined,
    existingPty: RuntimePtyWorktreeRecord | undefined,
    mainOwnership: MainOwnershipWatch
  ): void {
    const { records, registry } = this.deps
    registry.recordPtyWorktree(
      ptyId,
      leaf.worktreeId,
      buildNonMainLeafPtyRecordUpdate({
        leaf,
        existing,
        existingPty,
        paneKey: records.makeRuntimePaneKey(leaf),
        graphSequence: records.graphSequence
      })
    )
    mainOwnership.recheck()
  }

  /** The pane shows another process now: its handle goes, unless it waits for a slept agent to wake. */
  releaseReplacedHandle(
    leafKey: string,
    nextLeaf: RuntimeLeafRecord,
    previousPtyId: string | null,
    ptyId: string | null,
    ptyGeneration: number
  ): void {
    const { sleptLeafHandles, terminalHandleRetirement, terminalIdentity } = this.deps.records
    if (!sleptLeafHandles.retain(nextLeaf, previousPtyId, ptyId, ptyGeneration)) {
      // A pane whose exit was never proven gets a new handle, so a send can restart it.
      if (previousPtyId && ptyId === null && this.hasProvenExit(previousPtyId)) {
        const handle = terminalIdentity.leafHandles.get(leafKey)
        const record = handle ? terminalIdentity.handles.get(handle) : undefined
        if (handle && record?.ptyId === previousPtyId && record.ptyGeneration !== ptyGeneration) {
          terminalIdentity.setHandle(handle, { ...record, ptyGeneration })
        }
        return
      }
      terminalHandleRetirement.retireLeaf(leafKey)
    }
  }

  private hasProvenExit(ptyId: string): boolean {
    const exitCode =
      this.deps.records.ptysById.get(ptyId)?.lastExitCode ?? UNVERIFIED_PROCESS_EXIT_CODE
    return this.hasExited(ptyId) && isProvenProcessExit(exitCode)
  }

  private hasExited(ptyId: string): boolean {
    return this.deps.ptyHost.getPtyLivenessVerdict(ptyId)?.status === 'exited'
  }
}
