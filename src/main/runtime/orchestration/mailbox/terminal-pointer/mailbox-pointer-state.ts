export type OrchestrationMailboxDeliveryFlight = {
  enterTimer: ReturnType<typeof setTimeout> | null
  stagedMessageIds: string[]
  submitEnter: ((options?: { deferred?: boolean }) => void) | null
  deferredUntilIdle: boolean
  idleObservedWhileDeferred: boolean
  /** The incarnation that staged this flight, so retirement can name the rows it owns. */
  processIncarnation?: string
  /** Mailbox handle this flight staged a pointer for. */
  mailboxHandle?: string
  /** Typed driving input revision sampled right before this flight wrote its pointer. */
  typedInputRevisionAtWrite?: number
}

/** A mailbox waiting behind a terminal's in-flight pointer, with the types its waiters reserve. */
type ParkedOrchestrationMailboxDeliveries = Map<string, ReadonlySet<string> | undefined>

/** Per-mailbox reserved message types carried across delayed PTY delivery retries. */
export type DeferredReservedTypesByMailbox = ReadonlyMap<string, ReadonlySet<string> | undefined>

/** Deferred deliveries of one mailbox keep the union of their reserved types when every one
 *  reserves some; an unreserved delivery lifts the reservation, as it may type everything. */
export function mergeDeferredReservedTypes(
  hasPrior: boolean,
  prior: ReadonlySet<string> | undefined,
  reservedTypes: ReadonlySet<string> | undefined
): Set<string> | undefined {
  const current = reservedTypes && reservedTypes.size > 0 ? reservedTypes : undefined
  if (!hasPrior) {
    return current ? new Set(current) : undefined
  }
  return prior && current ? new Set([...prior, ...current]) : undefined
}

/** Merge per-mailbox deferred reservations without letting one mailbox's types affect another. */
export function mergeDeferredReservedTypesByMailbox(
  prior: DeferredReservedTypesByMailbox | undefined,
  incoming: DeferredReservedTypesByMailbox | undefined
): Map<string, ReadonlySet<string> | undefined> | undefined {
  if (!prior?.size && !incoming?.size) {
    return undefined
  }
  const merged = new Map<string, ReadonlySet<string> | undefined>(prior)
  for (const [mailboxHandle, reservedTypes] of incoming ?? []) {
    merged.set(
      mailboxHandle,
      mergeDeferredReservedTypes(
        merged.has(mailboxHandle),
        merged.get(mailboxHandle),
        reservedTypes
      )
    )
  }
  return merged
}

type MailboxWatermark = {
  ptyId: string
  sequence: number
  active: boolean
  flight: OrchestrationMailboxDeliveryFlight
}

export class OrchestrationMailboxPointerState {
  private readonly flightsByPtyId = new Map<string, OrchestrationMailboxDeliveryFlight>()
  private readonly coldParkedPtys = new Set<string>()
  private readonly parkedDeliveriesByPtyId = new Map<string, ParkedOrchestrationMailboxDeliveries>()
  private readonly watermarkByMailbox = new Map<string, MailboxWatermark>()
  private readonly watermarkMailboxesByPtyId = new Map<string, Set<string>>()
  private readonly parkedTypesByMailbox = new Map<string, ReadonlySet<string> | null>()

  hasFlight(ptyId: string): boolean {
    return this.flightsByPtyId.has(ptyId)
  }

  isDeferred(ptyId: string): boolean {
    return this.flightsByPtyId.get(ptyId)?.deferredUntilIdle === true
  }

  deferredMailboxHandle(ptyId: string): string | null {
    const flight = this.flightsByPtyId.get(ptyId)
    return flight?.deferredUntilIdle ? (flight.mailboxHandle ?? null) : null
  }

  beginFlight(ptyId: string): OrchestrationMailboxDeliveryFlight {
    const flight = {
      enterTimer: null,
      stagedMessageIds: [],
      submitEnter: null,
      deferredUntilIdle: false,
      idleObservedWhileDeferred: false
    }
    this.flightsByPtyId.set(ptyId, flight)
    return flight
  }

  isCurrentFlight(ptyId: string, flight: OrchestrationMailboxDeliveryFlight): boolean {
    return this.flightsByPtyId.get(ptyId) === flight
  }

  deferFlightUntilIdle(ptyId: string): boolean {
    const flight = this.flightsByPtyId.get(ptyId)
    if (!flight) {
      return false
    }
    if (flight.enterTimer != null) {
      clearTimeout(flight.enterTimer)
      flight.enterTimer = null
    }
    flight.deferredUntilIdle = true
    flight.idleObservedWhileDeferred = false
    return true
  }

  markPtyColdParked(ptyId: string): void {
    this.coldParkedPtys.add(ptyId)
  }

  clearPtyColdParked(ptyId: string): void {
    this.coldParkedPtys.delete(ptyId)
  }

  deferFlightIfColdParked(ptyId: string): boolean {
    return this.coldParkedPtys.has(ptyId) && this.deferFlightUntilIdle(ptyId)
  }

  takeResumableDeferredEnter(ptyId: string, lastAgentStatus: string | null) {
    // As in observeAgentWorking: a cold-parked terminal's deferred Enter waits for rest.
    return this.coldParkedPtys.has(ptyId) && lastAgentStatus !== 'idle'
      ? null
      : this.takeDeferredEnter(ptyId)
  }

  takeDeferredEnter(ptyId: string) {
    const flight = this.flightsByPtyId.get(ptyId)
    if (!flight?.deferredUntilIdle) {
      return null
    }
    if (!flight.submitEnter) {
      flight.idleObservedWhileDeferred = true
      return null
    }
    const submitEnter = flight.submitEnter
    flight.submitEnter = null
    flight.deferredUntilIdle = false
    flight.idleObservedWhileDeferred = false
    return submitEnter
  }

  settleFlight(
    ptyId: string,
    flight: OrchestrationMailboxDeliveryFlight
  ): ParkedOrchestrationMailboxDeliveries | null {
    if (!this.isCurrentFlight(ptyId, flight)) {
      return null
    }
    this.flightsByPtyId.delete(ptyId)
    const parked = this.parkedDeliveriesByPtyId.get(ptyId) ?? null
    this.parkedDeliveriesByPtyId.delete(ptyId)
    return parked
  }

  parkDelivery(ptyId: string, mailboxHandle: string, reservedTypes?: ReadonlySet<string>): void {
    const parked: ParkedOrchestrationMailboxDeliveries =
      this.parkedDeliveriesByPtyId.get(ptyId) ?? new Map()
    parked.set(
      mailboxHandle,
      mergeDeferredReservedTypes(
        parked.has(mailboxHandle),
        parked.get(mailboxHandle),
        reservedTypes
      )
    )
    this.parkedDeliveriesByPtyId.set(ptyId, parked)
  }

  hasActiveWatermark(mailboxHandle: string): boolean {
    return this.watermarkByMailbox.get(mailboxHandle)?.active === true
  }

  deferredActiveWatermarkOwner(
    mailboxHandle: string,
    callerPtyId: string
  ): { ptyId: string; flight: OrchestrationMailboxDeliveryFlight } | null {
    const owner = this.watermarkByMailbox.get(mailboxHandle)
    if (!owner?.active || owner.ptyId === callerPtyId) {
      return null
    }
    const flight = this.flightsByPtyId.get(owner.ptyId)
    return flight === owner.flight && flight.deferredUntilIdle
      ? { ptyId: owner.ptyId, flight }
      : null
  }

  releaseDeferredFlight(
    ptyId: string,
    expectedFlight?: OrchestrationMailboxDeliveryFlight
  ): {
    flight: OrchestrationMailboxDeliveryFlight
    mailboxHandle: string | null
    parked: ParkedOrchestrationMailboxDeliveries | null
  } | null {
    const flight = this.flightsByPtyId.get(ptyId)
    if (!flight?.deferredUntilIdle || (expectedFlight && flight !== expectedFlight)) {
      return null
    }
    this.flightsByPtyId.delete(ptyId)
    const parked = this.parkedDeliveriesByPtyId.get(ptyId) ?? null
    this.parkedDeliveriesByPtyId.delete(ptyId)
    const mailboxHandle = flight.mailboxHandle ?? null
    const owner = mailboxHandle ? this.watermarkByMailbox.get(mailboxHandle) : undefined
    // Match both ptyId and flight so releasing a stale flight can never clear a new owner's watermark.
    if (mailboxHandle && owner) {
      this.clearWatermark(mailboxHandle, owner.sequence, ptyId, flight)
    }
    return { flight, mailboxHandle, parked }
  }

  releaseSupersededWatermark(
    mailboxHandle: string,
    messages: readonly { id: string }[],
    newestSequence: number,
    ptyId: string
  ): boolean {
    const owner = this.watermarkByMailbox.get(mailboxHandle)
    if (!owner || newestSequence > owner.sequence) {
      return true
    }
    if (owner.active) {
      return false
    }
    // Urgent mail goes ahead of older mail, so a page the owner's pointer never carried can be older.
    return (
      !messages.some(({ id }) => owner.flight.stagedMessageIds.includes(id)) ||
      (owner.ptyId !== ptyId && this.clearWatermark(mailboxHandle, owner.sequence, owner.ptyId))
    )
  }

  setWatermark(
    mailbox: string,
    sequence: number,
    ptyId: string,
    flight: OrchestrationMailboxDeliveryFlight
  ): void {
    const prior = this.watermarkByMailbox.get(mailbox)
    if (prior && prior.ptyId !== ptyId) {
      this.removeWatermarkPtyIndex(mailbox, prior.ptyId)
    }
    this.watermarkByMailbox.set(mailbox, { ptyId, sequence, active: true, flight })
    const mailboxes = this.watermarkMailboxesByPtyId.get(ptyId) ?? new Set<string>()
    mailboxes.add(mailbox)
    this.watermarkMailboxesByPtyId.set(ptyId, mailboxes)
  }

  clearWatermark(
    mailbox: string,
    sequence: number,
    ptyId: string,
    flight?: OrchestrationMailboxDeliveryFlight
  ): boolean {
    if (!this.matchingWatermark(mailbox, sequence, ptyId, flight)) {
      return false
    }
    this.watermarkByMailbox.delete(mailbox)
    this.removeWatermarkPtyIndex(mailbox, ptyId)
    return true
  }

  deactivateWatermark(
    mailbox: string,
    sequence: number,
    ptyId: string,
    flight?: OrchestrationMailboxDeliveryFlight
  ): boolean {
    const owner = this.matchingWatermark(mailbox, sequence, ptyId, flight)
    if (!owner) {
      return false
    }
    owner.active = false
    return true
  }

  private matchingWatermark(
    mailbox: string,
    sequence: number,
    ptyId: string,
    flight?: OrchestrationMailboxDeliveryFlight
  ): MailboxWatermark | null {
    const owner = this.watermarkByMailbox.get(mailbox)
    return owner &&
      owner.ptyId === ptyId &&
      owner.sequence === sequence &&
      (!flight || owner.flight === flight)
      ? owner
      : null
  }

  parkRedelivery(mailboxHandle: string, reservedTypes?: ReadonlySet<string>): void {
    const merged = mergeDeferredReservedTypes(
      this.parkedTypesByMailbox.has(mailboxHandle),
      this.parkedTypesByMailbox.get(mailboxHandle) ?? undefined,
      reservedTypes
    )
    this.parkedTypesByMailbox.set(mailboxHandle, merged ?? null)
  }

  takeRedelivery(mailboxHandle: string, force: boolean): ReadonlySet<string> | null | undefined {
    const parkedTypes = this.parkedTypesByMailbox.get(mailboxHandle)
    if (!force && parkedTypes === undefined) {
      return undefined
    }
    this.parkedTypesByMailbox.delete(mailboxHandle)
    return parkedTypes ?? null
  }

  retirePty(ptyId: string): {
    flight: OrchestrationMailboxDeliveryFlight | undefined
    releasedMailboxes: string[]
  } {
    this.coldParkedPtys.delete(ptyId)
    const flight = this.flightsByPtyId.get(ptyId)
    this.flightsByPtyId.delete(ptyId)
    this.parkedDeliveriesByPtyId.delete(ptyId)
    const releasedMailboxes: string[] = []
    for (const mailboxHandle of this.watermarkMailboxesByPtyId.get(ptyId) ?? []) {
      const owner = this.watermarkByMailbox.get(mailboxHandle)
      if (owner?.ptyId === ptyId && this.clearWatermark(mailboxHandle, owner.sequence, ptyId)) {
        releasedMailboxes.push(mailboxHandle)
      }
    }
    this.watermarkMailboxesByPtyId.delete(ptyId)
    return { flight, releasedMailboxes }
  }

  private removeWatermarkPtyIndex(mailbox: string, ptyId: string): void {
    const mailboxes = this.watermarkMailboxesByPtyId.get(ptyId)
    mailboxes?.delete(mailbox)
    if (mailboxes?.size === 0) {
      this.watermarkMailboxesByPtyId.delete(ptyId)
    }
  }
}
