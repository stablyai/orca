import type {
  RuntimePtyWorktreeRecord,
  RuntimeWorktreeTerminalSleepState,
  ChatWorkerRelease
} from '../records/runtime-terminal-state-records'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import type { WorktreeTerminalInventory } from './worktree-terminal-inventory'
import type { TerminalIntentionalStops } from './terminal-intentional-stops'
import type { WorktreeTerminalLeases } from './worktree-terminal-leases'
import type {
  WorktreeSleepResumeCapture,
  WorktreeSleepResumeRecorder
} from './worktree-sleep-resume-records'
import { commitSleptPtys, type SleptPtyCommitHost } from './slept-pty-commit'
import {
  type ResolvedWorktree,
  includeTargetResolvedWorktree
} from '../../workspaces/catalog/runtime-worktree-path-identity'
import type { WorktreeSleepScope } from './worktree-terminal-sleep-key'
import type { RuntimeWorktreeTerminalSleepResult } from '#shared/terminal/runtime/runtime-terminal-contracts'
import { withoutCwdGuesses } from './worktree-pty-collection'
import { findFailedStop, sleepStopFailure, sleptNothing } from './worktree-terminal-sleep-result'
import { recordedTerminalSleepHandles } from './worktree-terminal-sleep-events'
import { teardownRpcDeadline } from '../../workspaces/removal/worktree-teardown-deadline'

// Renderer waits 15s; release the spawn fence and return verified failure before its deadline.
export const WORKTREE_TERMINAL_SLEEP_TIMEOUT_MS = 12_000
type WorktreeTerminalSleepHost = SleptPtyCommitHost & {
  getPtys(): ReadonlyMap<string, RuntimePtyWorktreeRecord>
  getPtyController(): RuntimePtyController | null
  getTerminalHandlesForPtyId(ptyId: string): string[]
  noteWorkspaceSleepStops(ptyIds: readonly string[]): void
  /** False once the pane is closed or runs another process. */
  stillHoldsPane(ptyId: string): boolean
}
/** Puts a worktree's terminals to sleep: records their agents, stops them and keeps what wakes them. */
export class WorktreeTerminalSleep {
  private generation = 0

  constructor(
    private readonly host: WorktreeTerminalSleepHost,
    private readonly leases: WorktreeTerminalLeases,
    private readonly inventory: WorktreeTerminalInventory,
    private readonly intentionalPtyStops: TerminalIntentionalStops,
    private readonly sleepResumeRecords: WorktreeSleepResumeRecorder
  ) {}

  /** The process ended after its sleep was called off: it sleeps now, under a generation of its own. */
  commitLate(worktreeId: string, ptyId: string): void {
    if (!this.host.stillHoldsPane(ptyId)) {
      return
    }
    this.leases.noteLateSleepEnd(worktreeId)
    commitSleptPtys(this.host, {
      worktreeId,
      generation: ++this.generation,
      ptyIds: [ptyId],
      pendingPtyIds: new Set(),
      committedPtyIds: new Set(),
      terminalHandlesByPtyId: { [ptyId]: this.host.getTerminalHandlesForPtyId(ptyId) }
    })
  }

  async sleep(
    worktree: ResolvedWorktree,
    scope: WorktreeSleepScope,
    {
      soleLivePtyId,
      workerRelease
    }: { soleLivePtyId?: string; workerRelease?: ChatWorkerRelease } = {}
  ): Promise<RuntimeWorktreeTerminalSleepResult> {
    const sleepDeadline = Date.now() + WORKTREE_TERMINAL_SLEEP_TIMEOUT_MS
    const releaseMutation = await this.leases.acquire(worktree.id, 'exclusive', sleepDeadline)
    const { key, fence, list, listWorkspaceId } = scope
    // The list's own terminals, fenced: a same-id twin's PTYs are another host's; a cwd guess may
    // be a same-path sibling's (#36716).
    const liveHere = (fresh: ReadonlySet<string>) =>
      withoutCwdGuesses(
        this.host.getPtys(),
        this.inventory.livePtyIds(worktree.id, list, fresh, fence)
      )
    const existingSleepState = this.leases.sleepStates.get(key)
    if (existingSleepState?.phase === 'sleeping') {
      const retry = existingSleepState.workerRelease && workerRelease
      existingSleepState.workerRelease = retry && { stopped: false }
      try {
        const resolvedWorktrees = includeTargetResolvedWorktree(
          await this.inventory.resolvedWorktrees(),
          worktree
        )
        const refreshedPtyLiveness = await this.inventory.refresh(
          resolvedWorktrees,
          worktree.id,
          sleepDeadline
        )
        if (!refreshedPtyLiveness) {
          throw new Error('terminal_liveness_unavailable')
        }
        if (liveHere(refreshedPtyLiveness).size === 0) {
          if (retry) {
            existingSleepState.workerRelease = retry
          }
          releaseMutation()
          return sleptNothing()
        }
        this.host.emitClientEvent({
          type: 'worktreeTerminalSleepState',
          worktreeId: existingSleepState.worktreeId,
          generation: existingSleepState.generation,
          phase: 'woken',
          ptyIds: existingSleepState.ptyIds,
          terminalHandles: existingSleepState.terminalHandles
        })
        this.leases.sleepStates.delete(key)
      } catch (error) {
        releaseMutation()
        throw error
      }
    }
    const priorPartialState = existingSleepState?.phase === 'partial' ? existingSleepState : null
    const committedPtyIds = new Set(priorPartialState?.ptyIds ?? [])
    const terminalHandlesByPtyId = { ...priorPartialState?.terminalHandlesByPtyId }
    const handlesOf = (ptyIds: Iterable<string>) =>
      recordedTerminalSleepHandles(ptyIds, terminalHandlesByPtyId)
    const pendingPtyIds = new Set<string>()
    let generation = 0
    let fullyCommitted = false
    const stateNow = (
      phase: RuntimeWorktreeTerminalSleepState['phase']
    ): RuntimeWorktreeTerminalSleepState => ({
      worktreeId: listWorkspaceId,
      generation,
      phase,
      ptyIds: [...committedPtyIds].sort(),
      terminalHandles: handlesOf(committedPtyIds),
      terminalHandlesByPtyId
    })
    const settleReversibleStops = new Map<string, (stopped: boolean) => void>()
    try {
      const resolvedWorktrees = includeTargetResolvedWorktree(
        await this.inventory.resolvedWorktrees(),
        worktree
      )
      const refreshedPtyLiveness = await this.inventory.refresh(
        resolvedWorktrees,
        worktree.id,
        sleepDeadline
      )
      if (!refreshedPtyLiveness) {
        throw new Error('terminal_liveness_unavailable')
      }
      const livePtyIds = liveHere(refreshedPtyLiveness)
      // Why under the lock: any other live terminal here is a user's, and no spawn can slip in now.
      if (soleLivePtyId && [...livePtyIds].some((ptyId) => ptyId !== soleLivePtyId)) {
        return sleptNothing(livePtyIds)
      }
      // The release found no terminal here, so a live one was opened since. A throw keeps the workspace awake.
      if (workerRelease && livePtyIds.size > 0) {
        throw new Error('terminal_worktree_sleep_terminal_opened')
      }
      // Why before any state or event: a refused sole sleep retries every sweep and must stay silent.
      // Why before the stop: a PTY's exit clears its hook rows, and with them the session ids.
      let resumeCapture: WorktreeSleepResumeCapture | undefined
      if (soleLivePtyId && livePtyIds.has(soleLivePtyId)) {
        resumeCapture = await this.sleepResumeRecords.capture(listWorkspaceId, livePtyIds)
        // Stopping a live agent no record can resume loses its conversation (as in agent-terminal-sleep).
        if (resumeCapture.get(soleLivePtyId)?.liveUnresumable) {
          return sleptNothing(livePtyIds)
        }
      }
      generation = ++this.generation
      for (const ptyId of livePtyIds) {
        pendingPtyIds.add(ptyId)
        terminalHandlesByPtyId[ptyId] = this.host.getTerminalHandlesForPtyId(ptyId)
      }
      const liveTerminalHandles = handlesOf(livePtyIds)
      this.leases.sleepStates.set(key, stateNow('stopping'))
      this.host.emitClientEvent({
        type: 'worktreeTerminalSleepState',
        worktreeId: listWorkspaceId,
        generation,
        phase: 'started',
        ptyIds: [...livePtyIds].sort(),
        terminalHandles: liveTerminalHandles
      })
      if (committedPtyIds.size > 0) {
        this.host.emitClientEvent({
          type: 'worktreeTerminalSleepState',
          worktreeId: listWorkspaceId,
          generation,
          phase: 'committed',
          ptyIds: [...committedPtyIds].sort(),
          terminalHandles: handlesOf(committedPtyIds)
        })
      }
      if (livePtyIds.size === 0) {
        this.leases.sleepStates.set(key, {
          ...stateNow('sleeping'),
          ...(workerRelease && !priorPartialState ? { workerRelease } : {})
        })
        fullyCommitted = true
        return sleptNothing()
      }
      resumeCapture ??= await this.sleepResumeRecords.capture(listWorkspaceId, livePtyIds)
      const ptyController = this.host.getPtyController()
      if (!ptyController?.stopAndWait) {
        throw new Error('terminal_worktree_sleep_unavailable')
      }
      const stopAndWait = ptyController.stopAndWait.bind(ptyController)
      const orderedLivePtyIds = [...livePtyIds].sort()
      // Before the stop: an exit wait settling on it must not take the pane for an Agent-slept one.
      this.host.noteWorkspaceSleepStops(orderedLivePtyIds)
      for (const ptyId of orderedLivePtyIds) {
        settleReversibleStops.set(
          ptyId,
          this.intentionalPtyStops.mark(
            ptyId,
            'reversible',
            this.host.getPtys().get(ptyId)?.incarnationId ?? null,
            () => {
              this.commitLate(listWorkspaceId, ptyId)
              void this.sleepResumeRecords.persist(listWorkspaceId, resumeCapture, [ptyId])
            }
          )
        )
      }
      const stopResults = await Promise.allSettled(
        orderedLivePtyIds.map(async (ptyId) => {
          const stopped = await stopAndWait(ptyId, {
            keepHistory: true,
            deadlineMs: teardownRpcDeadline(sleepDeadline)
          })
          settleReversibleStops.get(ptyId)?.(stopped)
          return { ptyId, stopped }
        })
      )
      const successfulStopPtyIds = orderedLivePtyIds.filter((_, index) => {
        const result = stopResults[index]
        return result?.status === 'fulfilled' && result.value.stopped
      })
      const failedStopIndex = findFailedStop(stopResults)
      const postStopLiveness = await this.inventory.refresh(
        resolvedWorktrees,
        worktree.id,
        sleepDeadline
      )
      if (!postStopLiveness) {
        commitSleptPtys(this.host, {
          worktreeId: listWorkspaceId,
          generation,
          ptyIds: successfulStopPtyIds,
          pendingPtyIds,
          committedPtyIds,
          terminalHandlesByPtyId
        })
        // Why: the stops were acknowledged and their hook rows are gone; a retry has nothing to capture.
        await this.sleepResumeRecords.persist(listWorkspaceId, resumeCapture, successfulStopPtyIds)
        if (failedStopIndex !== -1) {
          const failedStop = stopResults[failedStopIndex]
          throw Object.assign(new Error(sleepStopFailure(failedStop)), {
            ptyId: orderedLivePtyIds[failedStopIndex],
            ...(failedStop.status === 'rejected' ? { cause: failedStop.reason } : {})
          })
        }
        return {
          stopped: successfulStopPtyIds.length,
          stoppedPtyIds: successfulStopPtyIds,
          livePtyIds: [...livePtyIds].sort(),
          postStopVerified: false,
          postStopFailure: 'terminal_liveness_unavailable'
        }
      }
      const remainingLivePtyIds = liveHere(postStopLiveness)
      const provenStoppedPtyIds = orderedLivePtyIds.filter(
        (ptyId) => !remainingLivePtyIds.has(ptyId)
      )
      commitSleptPtys(this.host, {
        worktreeId: listWorkspaceId,
        generation,
        ptyIds: provenStoppedPtyIds,
        pendingPtyIds,
        committedPtyIds,
        terminalHandlesByPtyId
      })
      await this.sleepResumeRecords.persist(listWorkspaceId, resumeCapture, provenStoppedPtyIds)
      if (failedStopIndex !== -1 && remainingLivePtyIds.size > 0) {
        const failedStop = stopResults[failedStopIndex]
        console.error('[runtime] worktree terminal sleep physical stop failed', {
          worktreeId: listWorkspaceId,
          ptyId: orderedLivePtyIds[failedStopIndex],
          cause: failedStop.status === 'rejected' ? failedStop.reason : 'stop_not_acknowledged'
        })
        throw Object.assign(new Error(sleepStopFailure(failedStop)), {
          ptyId: orderedLivePtyIds[failedStopIndex],
          remainingLivePtyIds: [...remainingLivePtyIds].sort(),
          ...(failedStop.status === 'rejected' ? { cause: failedStop.reason } : {})
        })
      }
      if (remainingLivePtyIds.size > 0) {
        return {
          stopped: successfulStopPtyIds.length,
          stoppedPtyIds: successfulStopPtyIds,
          livePtyIds: [...livePtyIds].sort(),
          postStopVerified: false,
          postStopFailure: 'terminal_worktree_sleep_still_live',
          remainingLivePtyIds: [...remainingLivePtyIds].sort()
        }
      }
      this.leases.sleepStates.set(key, stateNow('sleeping'))
      fullyCommitted = true
      return {
        stopped: provenStoppedPtyIds.length,
        stoppedPtyIds: provenStoppedPtyIds,
        livePtyIds: [...livePtyIds].sort(),
        postStopVerified: true
      }
    } finally {
      for (const settleStop of settleReversibleStops.values()) {
        settleStop(false)
      }
      if (!fullyCommitted && generation > 0) {
        const cancelledPtyIds = [...pendingPtyIds].sort()
        if (cancelledPtyIds.length > 0) {
          this.host.emitClientEvent({
            type: 'worktreeTerminalSleepState',
            worktreeId: listWorkspaceId,
            generation,
            phase: 'cancelled',
            ptyIds: cancelledPtyIds,
            terminalHandles: handlesOf(cancelledPtyIds)
          })
        }
        if (committedPtyIds.size > 0) {
          this.leases.sleepStates.set(key, stateNow('partial'))
        } else {
          this.leases.sleepStates.delete(key)
        }
      }
      releaseMutation()
    }
  }
}
