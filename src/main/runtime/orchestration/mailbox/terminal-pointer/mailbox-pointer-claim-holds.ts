import type { OrchestrationMailboxDeliveryFlight } from './mailbox-pointer-state'

/** Flights that may still write their reservation after they retire. Rows match a reservation
 *  only by PTY and incarnation, so a newer flight's stage takes the ids it restages from them. */
export class MailboxPointerClaimHolds {
  private readonly heldByPtyId = new Map<string, Set<OrchestrationMailboxDeliveryFlight>>()

  hold(ptyId: string, flight: OrchestrationMailboxDeliveryFlight): void {
    const held = this.heldByPtyId.get(ptyId) ?? new Set()
    held.add(flight)
    this.heldByPtyId.set(ptyId, held)
  }

  drop(ptyId: string, flight: OrchestrationMailboxDeliveryFlight): void {
    const held = this.heldByPtyId.get(ptyId)
    if (held?.delete(flight) && held.size === 0) {
      this.heldByPtyId.delete(ptyId)
    }
  }

  /** `flight` reserved its mail, so no older flight on the PTY still claims it. */
  staged(ptyId: string, flight: OrchestrationMailboxDeliveryFlight): void {
    const taken = new Set(flight.stagedMessageIds)
    for (const held of this.heldByPtyId.get(ptyId) ?? []) {
      if (held !== flight) {
        held.stagedMessageIds = held.stagedMessageIds.filter((id) => !taken.has(id))
      }
    }
  }
}
