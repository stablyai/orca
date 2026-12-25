import type { OrchestrationMailboxPointerDelivery } from '../../orchestration/mailbox/terminal-pointer/mailbox-pointer-delivery'
import type { OrchestrationMessageWaiter } from '../../orchestration/mailbox/terminal-pointer/mailbox-pointer-eligibility'
import type { TerminalRunFactsRegister } from '../lifecycle/terminal-run-facts'
import type { TerminalInputHolds } from '../wait/terminal-input-holds'

export type WorkerStopInputQueueHost = {
  getPtyId(handle: string): string | null
  inputHolds(): Pick<TerminalInputHolds, 'beginWorkerStop' | 'endWorkerStop'>
  runFacts(): Pick<TerminalRunFactsRegister, 'readProcessStartedAt' | 'readLastTextInputAt'>
  pointerDelivery(): Pick<
    OrchestrationMailboxPointerDelivery<OrchestrationMessageWaiter>,
    'hasFlight'
  >
  /** Undefined without a database. */
  hasPendingPointer(ptyId: string): boolean | undefined
  deliverMail(ptyId: string): void
}

/** What a worker's stop needs to know, and hold back, of the input its agent queues behind a turn. */
export class WorkerStopInputQueue {
  constructor(private readonly host: WorkerStopInputQueueHost) {}

  /** Types no mail into this terminal while its worker is stopped; the returned call offers it again. */
  holdMail(handle: string): () => void {
    const ptyId = this.host.getPtyId(handle)
    if (!ptyId) {
      return () => {}
    }
    this.host.inputHolds().beginWorkerStop(ptyId)
    return () => {
      if (this.host.inputHolds().endWorkerStop(ptyId)) {
        this.host.deliverMail(ptyId)
      }
    }
  }

  /** No input can still wait behind the agent's turn. False when unknown, as in a process Orca attached to. */
  isEmptySince(handle: string, since: number | undefined): boolean {
    const ptyId = this.host.getPtyId(handle)
    const facts = this.host.runFacts()
    return (
      !!ptyId &&
      since !== undefined &&
      facts.readProcessStartedAt(ptyId) !== null &&
      this.isEmpty(ptyId, since, facts.readLastTextInputAt(ptyId))
    )
  }

  isEmpty(ptyId: string, since: number, lastInputAt: number | null): boolean {
    return (
      (lastInputAt === null || lastInputAt < since) &&
      !this.host.pointerDelivery().hasFlight(ptyId) &&
      this.host.hasPendingPointer(ptyId) === false
    )
  }
}
