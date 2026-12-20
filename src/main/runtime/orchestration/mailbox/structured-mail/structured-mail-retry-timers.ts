import { isHostShuttingDown } from '../../../../startup/quit/host-shutdown-state'
import type { MessageRow } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  messageTypeHasOrchestrationWaiter,
  type OrchestrationMessageWaiter
} from '../terminal-pointer/mailbox-pointer-eligibility'
import type { StructuredPointerDeliveryDependencies } from '../structured-pointer/structured-mailbox-pointer-host-contract'
import type { StructuredMailPasses } from '../structured-pointer/structured-mail-passes'
import {
  offerMailToAnyAgent,
  restoredMailNeedsRunningAgent
} from '../structured-pointer/restored-mail-admission'
import { scheduleMailRecheck } from './structured-mail-recheck'

type Timer = {
  cancel: () => void
  sessionId: string
  db: OrchestrationDb | null
  arrivals: Set<string>
  due: boolean
}

export type RetryDelivery = {
  passes: Pick<StructuredMailPasses, 'noteArrival' | 'arrivalIds'>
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
    const arrivals =
      armed?.db === db && armed.sessionId === sessionId
        ? armed.arrivals
        : new Set(this.delivery?.passes.arrivalIds(mailbox))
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
  arrived(mailbox: string, id?: string): void {
    this.delivery?.passes.noteArrival(mailbox, id)
    if (id) {
      this.pending.get(mailbox)?.arrivals.add(id)
    }
  }

  // Only the retry's own pass can lift recovery's no-start rule, never the timer itself.
  beginPass(mailbox: string, reservedTypes?: ReadonlySet<string>): void {
    const timer = this.pending.get(mailbox)
    if (!timer?.due) {
      return
    }
    this.pending.delete(mailbox)
    const { db, sessionId, arrivals } = timer
    if (
      !this.delivery ||
      !arrivals.size ||
      !db ||
      db.isClosed ||
      db !== this.delivery.deps.getDb() ||
      isHostShuttingDown()
    ) {
      return
    }
    if (restoredMailNeedsRunningAgent(mailbox)) {
      const { deps } = this.delivery
      if (
        deps.resolveStructuredTarget(mailbox)?.sessionId !== sessionId ||
        deps.host.mailHeld?.(sessionId, mailbox)
      ) {
        return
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
        return
      }
      const narrowed = deps.host.narrowBatch?.(sessionId, eligible, mailbox)
      if (narrowed && (narrowed.held || !narrowed.messages.length)) {
        return
      }
      offerMailToAnyAgent(mailbox)
    }
    for (const id of arrivals) {
      this.delivery.passes.noteArrival(mailbox, id)
    }
  }
}
