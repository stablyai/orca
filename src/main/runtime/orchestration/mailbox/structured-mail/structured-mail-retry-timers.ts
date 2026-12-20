import { isHostShuttingDown } from '../../../../startup/quit/host-shutdown-state'
import type { MessageRow } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  messageTypeHasOrchestrationWaiter,
  type OrchestrationMessageWaiter
} from '../terminal-pointer/mailbox-pointer-eligibility'
import type { StructuredPointerDeliveryDependencies } from '../structured-pointer/structured-mailbox-pointer-host-contract'
import type { StructuredMailPasses } from '../structured-pointer/structured-mail-passes'
import { scheduleMailRecheck } from './structured-mail-recheck'

type Timer = {
  cancel: () => void
  sessionId: string
  db: OrchestrationDb | null
  arrivals: Set<string>
  due: boolean
}

export type RetryDelivery = {
  passes: Pick<StructuredMailPasses, 'noteArrivals' | 'arrivalsFor'>
  deps: Pick<
    StructuredPointerDeliveryDependencies<OrchestrationMessageWaiter>,
    'getMessageWaiters' | 'resolveStructuredTarget' | 'host' | 'getDb'
  >
}

export class StructuredMailRetryTimers {
  private readonly pending = new Map<string, Timer>()

  constructor(
    private readonly recheck: (mailbox: string) => void,
    private readonly forget: (mailbox: string) => void,
    private readonly delivery?: RetryDelivery
  ) {}

  clear(mailbox: string): void {
    this.pending.get(mailbox)?.cancel()
    this.pending.delete(mailbox)
  }

  arm(mailbox: string, sessionId: string, delay: number): void {
    const db = this.delivery?.deps.getDb() ?? null
    const armed = this.pending.get(mailbox)
    const active = this.delivery?.passes.arrivalsFor(mailbox)
    const arrivals =
      armed?.db === db && armed.sessionId === sessionId ? armed.arrivals : new Set<string>()
    if (active?.db === db && active.sessionId === sessionId) {
      active.ids.forEach((id) => arrivals.add(id))
    }
    this.clear(mailbox)
    const cancel = scheduleMailRecheck(
      Math.max(0, delay),
      () => {
        timer.due = true
        this.recheck(mailbox)
      },
      () => this.forget(mailbox),
      this.delivery?.deps.getDb
    )
    if (!cancel) {
      this.forget(mailbox)
      return
    }
    const timer = { cancel, sessionId, db, arrivals, due: false }
    this.pending.set(mailbox, timer)
  }

  // A reply can join a mailbox whose previous send is already backing off.
  arrived(mailbox: string, id: string): void {
    const db = this.delivery?.deps.getDb()
    const sessionId = this.delivery?.deps.resolveStructuredTarget(mailbox)?.sessionId
    if (!this.delivery || !db || !sessionId) {
      return
    }
    this.delivery.passes.noteArrivals(mailbox, { db, sessionId, ids: new Set([id]) })
    const timer = this.pending.get(mailbox)
    if (timer?.db === db && timer.sessionId === sessionId) {
      timer.arrivals.add(id)
    }
  }

  // Firing while another card is being sent can't change that card's admission.
  beginPass(mailbox: string, reservedTypes?: ReadonlySet<string>): void {
    const timer = this.pending.get(mailbox)
    if (!timer?.due) {
      return
    }
    this.pending.delete(mailbox)
    const { db, sessionId, arrivals } = timer
    if (
      db &&
      !db.isClosed &&
      db === this.delivery?.deps.getDb() &&
      arrivals.size &&
      this.delivery.deps.resolveStructuredTarget(mailbox)?.sessionId === sessionId
    ) {
      this.delivery.passes.noteArrivals(mailbox, { db, sessionId, ids: arrivals, reservedTypes })
    }
  }

  // Check at the actual start, since another card or a reader can take the answer in the meantime.
  hasPendingReply(mailbox: string, sessionId: string): boolean {
    const active = this.delivery?.passes.arrivalsFor(mailbox)
    if (
      !this.delivery ||
      !active ||
      active.sessionId !== sessionId ||
      active.db.isClosed ||
      active.db !== this.delivery.deps.getDb() ||
      isHostShuttingDown()
    ) {
      return false
    }
    const { db, ids: arrivals, reservedTypes } = active
    const { deps } = this.delivery
    if (
      deps.resolveStructuredTarget(mailbox)?.sessionId !== sessionId ||
      deps.host.mailHeld?.(sessionId, mailbox)
    ) {
      return false
    }
    const waiters = deps.getMessageWaiters(mailbox)
    const held = db.getOutstandingMailboxDelivery(mailbox)?.messageIds
    const eligible: MessageRow[] = []
    for (const id of arrivals) {
      const message = db.getMessageById(id)
      if (
        message?.to_handle === mailbox &&
        !message.read &&
        message.delivery_contract === 'current_delivery' &&
        !message.pointer_enter_pending &&
        !held?.includes(id) &&
        !reservedTypes?.has(message.type) &&
        !messageTypeHasOrchestrationWaiter(waiters, message.type) &&
        // A rejected card stays reserved for a resend outside ordinary inbox selection.
        (!message.delivered_at || db.getStructuredMailSend(mailbox, id)?.session_id === sessionId)
      ) {
        eligible.push(message)
      }
    }
    if (!eligible.length) {
      return false
    }
    const narrowed = deps.host.narrowBatch?.(sessionId, eligible, mailbox)
    return !narrowed || (!narrowed.held && narrowed.messages.length > 0)
  }
}
