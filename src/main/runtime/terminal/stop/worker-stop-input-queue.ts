import { OrcaRuntimeWithResolveExitWaiters } from '../wait/terminal-wait-settlements'

/** What a worker's stop needs to know, and hold back, of the input its agent queues behind a turn. */
export abstract class OrcaRuntimeWithWorkerStopQueue extends OrcaRuntimeWithResolveExitWaiters {
  /** Types no mail into this terminal while its worker is stopped; the returned call offers it again. */
  holdMailForWorkerStop(handle: string): () => void {
    const ptyId = this.getTerminalPtyIdForHandle(handle)
    if (!ptyId) {
      return () => {}
    }
    this.terminalInputHolds.beginWorkerStop(ptyId)
    return () => {
      if (this.terminalInputHolds.endWorkerStop(ptyId)) {
        this.deliverPendingMessagesForPty(ptyId)
      }
    }
  }

  /** No input can still wait behind the agent's turn. False when unknown, as in a process Orca attached to. */
  hasNoInputQueuedSince(handle: string, since: number | undefined): boolean {
    const ptyId = this.getTerminalPtyIdForHandle(handle)
    return (
      !!ptyId &&
      since !== undefined &&
      this.terminalRunFacts.readProcessStartedAt(ptyId) !== null &&
      this.isInputQueueEmpty(ptyId, since, this.terminalRunFacts.readLastTextInputAt(ptyId))
    )
  }

  protected isInputQueueEmpty(ptyId: string, since: number, lastInputAt: number | null): boolean {
    return (
      (lastInputAt === null || lastInputAt < since) &&
      !this.orchestrationMailboxPointerDelivery.hasFlight(ptyId) &&
      this._orchestrationDb?.hasPendingMailboxPointerForPty(ptyId) === false
    )
  }
}
