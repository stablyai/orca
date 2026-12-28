// Shared desktop connector turn UI: status slots, activity throttle, turn-scoped Stop, persisted refs, and orphan sweep.
import { randomBytes } from 'node:crypto'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'

const MAX_RETIRED_STOPS = 500
export type StopTarget = { externalId: string; turnId?: number }
export type PersistedStatusRef<R = string> = { statusRef: R; deliveryIds: string[] }
export type ActiveTurnSlot<M, R = string> = {
  readonly accountId: string
  readonly externalId: string
  readonly stopToken: string
  readonly meta: M
  readonly deliveryIds: string[]
  readonly startedAt: number
  statusRef?: R
  turnId?: number
  lastUpdatedAt: number
  active: boolean
}
export type LocalTurnUiOptions<M, R = string> = {
  now?: () => number
  activityThrottleMs?: number
  statusKey?: (accountId: string, ref: R) => string
  onSlotStart?: (slot: ActiveTurnSlot<M, R>) => void
  onSlotStop?: (slot: ActiveTurnSlot<M, R>) => void
  postStatus?: (slot: ActiveTurnSlot<M, R>) => Promise<R | undefined>
  updateStatus?: (slot: ActiveTurnSlot<M, R>, text: string) => Promise<void>
  removeStatus: (accountId: string, statusRef: R, meta?: M) => Promise<void>
  persistStatus?: (slot: ActiveTurnSlot<M, R>, statusRef: R) => void | Promise<void>
  listPersistedStatuses?: (accountId: string) => PersistedStatusRef<R>[]
}

export class LocalTurnUi<M, R = string> {
  readonly turns = new Map<string, ActiveTurnSlot<M, R>[]>()
  readonly stops = new Map<string, ActiveTurnSlot<M, R>>()
  private readonly retired = new Map<string, number | null>()
  private readonly opening = new Set<ActiveTurnSlot<M, R>>()
  private readonly now: () => number
  private readonly throttleMs: number
  readonly keyOf: (accountId: string, ref: R) => string

  constructor(private readonly opts: LocalTurnUiOptions<M, R>) {
    this.now = opts.now ?? Date.now
    this.throttleMs = opts.activityThrottleMs ?? 3_000
    this.keyOf = opts.statusKey ?? ((acct, ref) => `${acct}\0${String(ref)}`)
  }

  async open(input: {
    accountId: string
    externalId: string
    deliveryId: string
    meta: M
    existingStatusRef?: R
    turnId?: number
  }): Promise<ActiveTurnSlot<M, R>> {
    const now = this.now()
    const slot: ActiveTurnSlot<M, R> = {
      accountId: input.accountId,
      externalId: input.externalId,
      stopToken: randomBytes(4).toString('hex'),
      meta: input.meta,
      deliveryIds: [input.deliveryId],
      startedAt: now,
      statusRef: input.existingStatusRef,
      turnId: input.turnId,
      lastUpdatedAt: now,
      active: true
    }
    this.opening.add(slot)
    this.opts.onSlotStart?.(slot)
    try {
      await this.post(slot)
    } catch (error) {
      await this.retireSlot(slot)
      throw error
    } finally {
      this.opening.delete(slot)
    }
    if (!slot.active) {
      await this.retireSlot(slot)
      return slot
    }
    const q = this.turns.get(slot.externalId) ?? []
    q.push(slot)
    this.turns.set(slot.externalId, q)
    this.stops.set(`t:${slot.stopToken}`, slot)
    return slot
  }

  /** Posts the status of a slot that has none, again when an earlier try failed. */
  async post(slot: ActiveTurnSlot<M, R>): Promise<void> {
    slot.statusRef ??= await this.opts.postStatus?.(slot)
    if (slot.statusRef !== undefined && slot.active) {
      this.bindStatusStop(slot, slot.statusRef)
      await this.persist(slot)
    }
  }

  activeSlot(extId: string): ActiveTurnSlot<M, R> | undefined {
    const live = this.turns.get(extId)?.at(-1)
    if (live?.active && live.statusRef !== undefined) {
      return live
    }
    for (const slot of this.opening) {
      if (slot.externalId === extId && slot.active) {
        return slot
      }
    }
    return undefined
  }

  async joinSlot(slot: ActiveTurnSlot<M, R>, deliveryId: string): Promise<boolean> {
    if (!slot.active || slot.statusRef === undefined) {
      return false
    }
    if (!slot.deliveryIds.includes(deliveryId)) {
      slot.deliveryIds.push(deliveryId)
      await this.persist(slot)
    }
    return true
  }

  trimSlotDeliveries(slot: ActiveTurnSlot<M, R>, answered: ReadonlySet<string>): boolean {
    const remaining = slot.deliveryIds.filter((id) => !answered.has(id))
    if (remaining.length === 0) {
      return false
    }
    if (remaining.length < slot.deliveryIds.length) {
      slot.deliveryIds.splice(0, slot.deliveryIds.length, ...remaining)
    }
    return true
  }

  bindTurnId(extId: string, turnId: number, deliveryId?: string): void {
    const q = this.turns.get(extId)
    const s =
      (deliveryId ? q?.find((x) => x.deliveryIds.includes(deliveryId)) : undefined) ??
      q?.find((x) => x.turnId === undefined) ??
      q?.[0]
    if (s) {
      s.turnId = turnId
    }
  }

  bindStatusStop = (s: ActiveTurnSlot<M, R>, ref: R): void =>
    void this.stops.set(`s:${this.keyOf(s.accountId, ref)}`, s)

  detachStatusStop(acct: string, ref: R, turnId: number | undefined, recordRetired = true): void {
    const key = `s:${this.keyOf(acct, ref)}`
    this.stops.delete(key)
    if (recordRetired) {
      this.retired.delete(key)
      this.retired.set(key, turnId ?? null)
      if (this.retired.size > MAX_RETIRED_STOPS) {
        this.retired.delete(this.retired.keys().next().value!)
      }
    }
  }

  resolveStopByToken(token: string): StopTarget | undefined {
    const s = this.stops.get(`t:${token}`)
    return s ? { externalId: s.externalId, turnId: s.turnId } : undefined
  }

  resolveStopByStatus(acct: string, extId: string, ref?: R): StopTarget | null {
    if (ref !== undefined) {
      const key = `s:${this.keyOf(acct, ref)}`
      const live = this.stops.get(key)
      if (live) {
        return { externalId: live.externalId, turnId: live.turnId }
      }
      if (this.retired.has(key)) {
        const turnId = this.retired.get(key)
        return turnId != null ? { externalId: extId, turnId } : null
      }
    }
    return { externalId: extId, turnId: this.turns.get(extId)?.[0]?.turnId }
  }

  async handleActivity(extId: string, text: string, turnId?: number) {
    const slot = this.turns.get(extId)?.[0]
    const now = this.now()
    if (!slot || slot.statusRef === undefined) {
      return false
    }
    slot.turnId ??= turnId
    if (now - slot.lastUpdatedAt < this.throttleMs) {
      return false
    }
    slot.lastUpdatedAt = now
    await this.opts.updateStatus?.(slot, text)
    return true
  }

  private pop(extId: string, only?: ActiveTurnSlot<M, R>) {
    const q = this.turns.get(extId)
    const slot = only ? q?.find((s) => s === only) : q?.[0]
    if (!q || !slot) {
      return undefined
    }
    q.splice(q.indexOf(slot), 1)
    if (!q.length) {
      this.turns.delete(extId)
    }
    return slot
  }

  async finishSlot(extId: string, only?: ActiveTurnSlot<M, R>) {
    const slot = this.pop(extId, only)
    if (slot) {
      await this.retireSlot(slot)
    }
    return slot
  }

  /** Takes these messages off the statuses that show them, closing each left with none; the first one
   *  they were on. A message with no status (closed, or from before a restart) touches no other's. */
  async finishDeliveries(
    extId: string,
    deliveryIds: readonly string[]
  ): Promise<ActiveTurnSlot<M, R> | undefined> {
    const ids = new Set(deliveryIds)
    const matched = (this.turns.get(extId) ?? []).filter((slot) =>
      slot.deliveryIds.some((id) => ids.has(id))
    )
    for (const slot of matched) {
      await (this.trimSlotDeliveries(slot, ids) ? this.persist(slot) : this.finishSlot(extId, slot))
    }
    return matched[0]
  }

  shiftTurn(extId: string, only?: ActiveTurnSlot<M, R>): ActiveTurnSlot<M, R> | undefined {
    const ended = this.pop(extId, only)
    if (ended) {
      this.stopSlot(ended, true)
    }
    return ended
  }

  persist = (s: ActiveTurnSlot<M, R>) =>
    s.statusRef !== undefined ? this.opts.persistStatus?.(s, s.statusRef) : undefined

  stopSlot(s: ActiveTurnSlot<M, R>, recordRetired: boolean): void {
    s.active = false
    this.opts.onSlotStop?.(s)
    this.stops.delete(`t:${s.stopToken}`)
    if (s.statusRef !== undefined) {
      this.detachStatusStop(s.accountId, s.statusRef, s.turnId, recordRetired)
    }
  }

  async retireSlot(slot: ActiveTurnSlot<M, R>): Promise<void> {
    this.stopSlot(slot, true)
    if (slot.statusRef !== undefined) {
      const ref = slot.statusRef
      slot.statusRef = undefined
      await this.opts.removeStatus(slot.accountId, ref, slot.meta)
    }
  }

  async sweepOrphans(
    accountId: string,
    journal: Pick<ConnectorReplyJournal, 'read'>,
    replyAccount: string,
    shouldContinue?: () => boolean
  ): Promise<void> {
    const shown = new Set<string>()
    // One without a status yet may have it on record already, under its deliveries.
    const unposted = new Set<string>()
    for (const slot of [...this.opening, ...[...this.turns.values()].flat()]) {
      if (slot.accountId !== accountId) {
        continue
      }
      if (slot.statusRef === undefined) {
        slot.deliveryIds.forEach((id) => unposted.add(id))
      } else {
        shown.add(this.keyOf(accountId, slot.statusRef))
      }
    }
    const isLive = (e: PersistedStatusRef<R>) =>
      shown.has(this.keyOf(accountId, e.statusRef)) || e.deliveryIds.some((id) => unposted.has(id))
    const stale = (this.opts.listPersistedStatuses?.(accountId) ?? []).filter((e) => !isLive(e))
    if (!stale.length) {
      return
    }
    const owed = new Set(
      (await journal.read()).filter((r) => r.account === replyAccount).map((r) => r.deliveryId)
    )
    for (const e of stale) {
      if (shouldContinue && !shouldContinue()) {
        return
      }
      if (e.deliveryIds.every((id) => !owed.has(id))) {
        await this.opts.removeStatus(accountId, e.statusRef)
      }
    }
  }

  clearAccount(accountId?: string): void {
    const hit = (s: ActiveTurnSlot<M, R>) => !accountId || s.accountId === accountId
    ;[...this.opening].filter(hit).forEach((s) => this.stopSlot(s, false))
    for (const [extId, q] of this.turns.entries()) {
      const keep = q.filter((s) => !hit(s))
      q.filter(hit).forEach((s) => this.stopSlot(s, false))
      if (keep.length) {
        this.turns.set(extId, keep)
      } else {
        this.turns.delete(extId)
      }
    }
  }
}
