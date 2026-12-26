import type { OrchestrationDb } from '../../db/orchestration-db'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { resolveRunBoundDispatchRecipient } from '../../../rpc/methods/orchestration/messaging/recipient-routing'
import type { RuntimeMessageWaiters } from '../../mailbox/runtime-message-waiters'

/** Workers resting while they wait on their own Run, where their Dispatch's mail is redirected. */
export class RedirectedMailWaits {
  // The Run can change hands before its wait ends, so its binding cannot name who was held.
  private readonly heldByMailbox = new Map<string, Set<string>>()

  constructor(
    private readonly runtime: OrcaRuntimeService,
    private readonly messageWaiters: () => Pick<RuntimeMessageWaiters, 'has'>
  ) {}

  hold(db: OrchestrationDb, dispatchId: string): boolean {
    const mailbox = resolveRunBoundDispatchRecipient(this.runtime, db, dispatchId)?.to
    if (!mailbox || !this.messageWaiters().has(mailbox)) {
      return false
    }
    const held = this.heldByMailbox.get(mailbox) ?? new Set()
    this.heldByMailbox.set(mailbox, held.add(`dispatch:${dispatchId}`))
    return true
  }

  /** The Dispatch mailboxes whose workers this wait held back. */
  release(mailbox: string): Iterable<string> {
    const held = this.heldByMailbox.get(mailbox) ?? []
    this.heldByMailbox.delete(mailbox)
    return held
  }
}
