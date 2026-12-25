import { OrcaRuntimeWithWorktreeSleepResumeRecording } from './worktree-sleep-resume-recording'
import {
  includeTargetResolvedWorktree,
  type ResolvedWorktree
} from '../../workspaces/catalog/runtime-worktree-path-identity'
import type { RuntimeWorktreeTerminalSleepResult } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { teardownRpcDeadline } from '../../workspaces/removal/worktree-teardown-deadline'
import { recordedTerminalSleepHandles } from './worktree-terminal-sleep-events'
import { sleptNothing } from './worktree-terminal-sleep-result'
import type {
  WorktreeSleepScope,
  WorktreeTerminalSleepOptions
} from './worktree-terminal-sleep-key'
import { withoutCwdGuesses } from './worktree-pty-collection'
// Renderer waits 15s; release the spawn fence and return verified failure before its deadline.
const WORKTREE_TERMINAL_SLEEP_TIMEOUT_MS = 12_000

export abstract class OrcaRuntimeWithSleepResolvedWorktreeTerminals extends OrcaRuntimeWithWorktreeSleepResumeRecording {
  protected async sleepResolvedWorktreeTerminals(
    worktree: ResolvedWorktree,
    scope: WorktreeSleepScope,
    { soleLivePtyId, stillWanted, workerRelease }: WorktreeTerminalSleepOptions = {}
  ): Promise<RuntimeWorktreeTerminalSleepResult> {
    const sleepDeadline = Date.now() + WORKTREE_TERMINAL_SLEEP_TIMEOUT_MS
    const releaseMutation = await this.acquireWorktreeTerminalMutation(
      worktree.id,
      'exclusive',
      sleepDeadline
    )
    const { key, fence, list, listWorkspaceId } = scope
    // The list's own terminals, fenced: a same-id twin's PTYs are another host's; a cwd guess may
    // be a same-path sibling's (#36716).
    const liveHere = (fresh: ReadonlySet<string>) =>
      withoutCwdGuesses(
        this.ptysById,
        this.getLivePtyIdsForWorktree(worktree.id, list, fresh, fence)
      )
    const resolveWorktrees = async () =>
      includeTargetResolvedWorktree([...(await this.getResolvedWorktreeMap()).values()], worktree)
    const existingSleepState = this.terminalSleepStateByHostWorktree.get(key)
    if (existingSleepState?.phase === 'sleeping') {
      const retry = existingSleepState.workerRelease && workerRelease
      existingSleepState.workerRelease = retry && { stopped: false }
      try {
        const resolvedWorktrees = await resolveWorktrees()
        const refreshedPtyLiveness = await this.refreshPtyWorktreeRecordsFromController(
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
        this.emitClientEvent({
          type: 'worktreeTerminalSleepState',
          worktreeId: existingSleepState.worktreeId,
          generation: existingSleepState.generation,
          phase: 'woken',
          ptyIds: existingSleepState.ptyIds,
          terminalHandles: existingSleepState.terminalHandles
        })
        this.terminalSleepStateByHostWorktree.delete(key)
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
    const settleReversibleStops = new Map<string, (stopped: boolean) => void>()
    try {
      const resolvedWorktrees = await resolveWorktrees()
      const refreshedPtyLiveness = await this.refreshPtyWorktreeRecordsFromController(
        resolvedWorktrees,
        worktree.id,
        sleepDeadline
      )
      if (!refreshedPtyLiveness) {
        throw new Error('terminal_liveness_unavailable')
      }
      const livePtyIds = liveHere(refreshedPtyLiveness)
      // Why under the lock: any other live terminal here is a user's, and no spawn can slip in now.
      const others = soleLivePtyId && [...livePtyIds].some((ptyId) => ptyId !== soleLivePtyId)
      if (others || stillWanted?.() === false) {
        return sleptNothing(livePtyIds)
      }
      // The release found no terminal here, so a live one was opened since. A throw keeps the workspace awake.
      if (workerRelease && livePtyIds.size > 0) {
        throw new Error('terminal_worktree_sleep_terminal_opened')
      }
      generation = ++this.terminalSleepGeneration
      for (const ptyId of livePtyIds) {
        pendingPtyIds.add(ptyId)
        terminalHandlesByPtyId[ptyId] = this.getTerminalHandlesForPtyId(ptyId)
      }
      const liveTerminalHandles = handlesOf(livePtyIds)
      this.terminalSleepStateByHostWorktree.set(key, {
        worktreeId: listWorkspaceId,
        generation,
        phase: 'stopping',
        ptyIds: [...committedPtyIds].sort(),
        terminalHandles: handlesOf(committedPtyIds),
        terminalHandlesByPtyId
      })
      this.emitClientEvent({
        type: 'worktreeTerminalSleepState',
        worktreeId: listWorkspaceId,
        generation,
        phase: 'started',
        ptyIds: [...livePtyIds].sort(),
        terminalHandles: liveTerminalHandles
      })
      if (committedPtyIds.size > 0) {
        this.emitClientEvent({
          type: 'worktreeTerminalSleepState',
          worktreeId: listWorkspaceId,
          generation,
          phase: 'committed',
          ptyIds: [...committedPtyIds].sort(),
          terminalHandles: handlesOf(committedPtyIds)
        })
      }
      if (livePtyIds.size === 0) {
        const terminalHandles = handlesOf(committedPtyIds)
        this.terminalSleepStateByHostWorktree.set(key, {
          worktreeId: listWorkspaceId,
          generation,
          phase: 'sleeping',
          ...(workerRelease && !priorPartialState ? { workerRelease } : {}),
          ptyIds: [...committedPtyIds].sort(),
          terminalHandles,
          terminalHandlesByPtyId
        })
        fullyCommitted = true
        return sleptNothing()
      }
      // Why before the stop: a PTY's exit clears its hook rows, and with them the session ids.
      const resumeCapture = await this.sleepResumeRecords.capture(listWorkspaceId, livePtyIds)
      // Why again: a viewer can attach during the capture; the finally cancels the started sleep.
      if (stillWanted?.() === false) {
        return sleptNothing(livePtyIds)
      }
      const ptyController = this.ptyController
      if (!ptyController?.stopAndWait) {
        throw new Error('terminal_worktree_sleep_unavailable')
      }
      const stopAndWait = ptyController.stopAndWait.bind(ptyController)
      const orderedLivePtyIds = [...livePtyIds].sort()
      // Before the stop: an exit wait settling on it must not take the pane for an Agent-slept one.
      this.noteWorkspaceSleepStops(orderedLivePtyIds)
      for (const ptyId of orderedLivePtyIds) {
        settleReversibleStops.set(
          ptyId,
          this.intentionalPtyStops.mark(
            ptyId,
            'reversible',
            this.ptysById.get(ptyId)?.incarnationId ?? null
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
      const failedStopIndex = stopResults.findIndex((result) =>
        result.status === 'rejected' ? true : !result.value.stopped
      )
      const postStopLiveness = await this.refreshPtyWorktreeRecordsFromController(
        resolvedWorktrees,
        worktree.id,
        sleepDeadline
      )
      if (!postStopLiveness) {
        this.commitWorktreeTerminalSleepPtys({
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
          throw Object.assign(new Error('terminal_worktree_sleep_failed'), {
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
      this.commitWorktreeTerminalSleepPtys({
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
        throw Object.assign(new Error('terminal_worktree_sleep_failed'), {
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
      const terminalHandles = handlesOf(committedPtyIds)
      this.terminalSleepStateByHostWorktree.set(key, {
        worktreeId: listWorkspaceId,
        generation,
        phase: 'sleeping',
        ptyIds: [...committedPtyIds].sort(),
        terminalHandles,
        terminalHandlesByPtyId
      })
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
          this.emitClientEvent({
            type: 'worktreeTerminalSleepState',
            worktreeId: listWorkspaceId,
            generation,
            phase: 'cancelled',
            ptyIds: cancelledPtyIds,
            terminalHandles: handlesOf(cancelledPtyIds)
          })
        }
        if (committedPtyIds.size > 0) {
          const terminalHandles = handlesOf(committedPtyIds)
          this.terminalSleepStateByHostWorktree.set(key, {
            worktreeId: listWorkspaceId,
            generation,
            phase: 'partial',
            ptyIds: [...committedPtyIds].sort(),
            terminalHandles,
            terminalHandlesByPtyId
          })
        } else {
          this.terminalSleepStateByHostWorktree.delete(key)
        }
      }
      releaseMutation()
    }
  }
}
