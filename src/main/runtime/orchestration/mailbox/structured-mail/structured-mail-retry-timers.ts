import { isHostShuttingDown } from '../../../../startup/quit/host-shutdown-state'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  messageTypeHasOrchestrationWaiter,
  selectOrchestrationPointerBatch,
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
  latest: number
  joined: boolean
  due: boolean
}

export type RetryDelivery = {
  passes: Pick<StructuredMailPasses, 'noteArrival' | 'hasArrival'>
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

  arm(mailbox: string, sessionId: string, delay: number, ids: readonly string[]): void {
    const db = this.delivery?.deps.getDb() ?? null
    const armed = this.pending.get(mailbox)
    const previous = armed?.db === db && armed.sessionId === sessionId ? armed : undefined
    const arrivals = previous?.arrivals ?? new Set<string>()
    if (!previous?.joined && this.delivery?.passes.hasArrival(mailbox)) {
      for (const id of ids) {
        arrivals.add(id)
      }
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
    const latest = previous?.latest ?? db?.getLatestUnreadMessageSequence(mailbox) ?? 0
    const timer = {
      cancel,
      sessionId,
      db,
      arrivals,
      latest,
      joined: previous?.joined ?? false,
      due: false
    }
    this.pending.set(mailbox, timer)
  }

  // A reply can join a mailbox whose previous send is already backing off.
  noteArrival(mailbox: string): void {
    this.delivery?.passes.noteArrival(mailbox)
    const timer = this.pending.get(mailbox)
    if (timer) {
      timer.joined = true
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
      (!arrivals.size && !timer.joined) ||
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
      const batch = selectOrchestrationPointerBatch({
        db,
        mailboxHandle: mailbox,
        waiters,
        reservedTypes,
        newestFirst: timer.joined
      })
      const eligible = batch.messages.filter(
        (message) => arrivals.has(message.id) || (timer.joined && message.sequence > timer.latest)
      )
      // A rejected card stays reserved for a resend outside the ordinary inbox selection.
      const held = db.getOutstandingMailboxDelivery(mailbox)?.messageIds
      for (const id of arrivals) {
        if (
          !held?.includes(id) &&
          db.getStructuredMailSend(mailbox, id)?.session_id === sessionId
        ) {
          const message = db.getMessageById(id)
          if (
            message &&
            db.areUnreadMessages(mailbox, [id]) &&
            !reservedTypes?.has(message.type) &&
            !messageTypeHasOrchestrationWaiter(waiters, message.type)
          ) {
            eligible.push(message)
          }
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
    this.delivery.passes.noteArrival(mailbox)
  }
}
