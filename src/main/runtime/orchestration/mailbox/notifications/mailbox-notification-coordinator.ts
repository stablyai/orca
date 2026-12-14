import type { OrchestrationDb } from '../../db/orchestration-db'
import { currentRunCoordinatorOrcaSessionId } from '../../db/runs/run-coordinator-orca-session'
import { structuredMailboxCustody } from '../routing/structured-session-mail-target'
import type {
  EscalationRetryConditions,
  MailPointerRepointScheduler
} from './mail-pointer-repoint-scheduler'
import {
  offerMailToAnyAgent,
  offerRestoredMailOnlyToRunningAgent
} from '../structured-pointer/restored-mail-admission'
import type {
  OrchestrationMailboxOwner,
  OrchestrationMailboxTerminal,
  RoutedOrchestrationMailbox
} from '../routing/mailbox-owner'
import type { OrchestrationMailboxPointerDelivery } from '../terminal-pointer/mailbox-pointer-delivery'
import type { DeferredReservedTypesByMailbox } from '../terminal-pointer/mailbox-pointer-state'
import type { OrchestrationMessageWaiter } from '../terminal-pointer/mailbox-pointer-eligibility'
import {
  hasUnfilteredOrchestrationWaiter,
  selectOrchestrationPointerBatch
} from '../terminal-pointer/mailbox-pointer-eligibility'
import type { OrchestrationStructuredMailboxPointerDelivery } from '../structured-pointer/structured-mailbox-pointer-delivery'

type NotificationCoordinatorDependencies<TWaiter extends OrchestrationMessageWaiter> = {
  mailboxOwner: OrchestrationMailboxOwner
  pointerDelivery: OrchestrationMailboxPointerDelivery<TWaiter>
  /** Sibling lane for workers that ARE a structured session; it has no PTY to type into. */
  structuredPointerDelivery?: OrchestrationStructuredMailboxPointerDelivery<TWaiter>
  getDb: () => OrchestrationDb | null
  getTerminalForHandle: (handle: string) => OrchestrationMailboxTerminal | null
  getPaneKeyForHandle: (handle: string) => string | undefined
  getMessageWaiters: (mailboxHandle: string) => ReadonlySet<TWaiter> | undefined
  hasTerminalHandle: (handle: string) => boolean
  deliverForHandle: (handle: string, reservedTypes?: ReadonlySet<string>) => void
  notifyMessageArrived: (handle: string, type: string, escalationId?: string) => void
  /** Waiters resolved together share one wake, so they share the batch the first one takes. */
  resolveMessageWaiters: (waiters: readonly TWaiter[]) => void
  repointScheduler?: MailPointerRepointScheduler
}

export class OrchestrationMailboxNotificationCoordinator<
  TWaiter extends OrchestrationMessageWaiter
> {
  constructor(private readonly deps: NotificationCoordinatorDependencies<TWaiter>) {}

  deliverForHandle(handle: string, reservedTypes?: ReadonlySet<string>): void {
    offerMailToAnyAgent(handle)
    if (this.deps.structuredPointerDelivery?.deliverForHandle(handle, reservedTypes)) {
      return
    }
    this.deps.pointerDelivery.deliverForHandle(handle, reservedTypes)
  }

  /** Mail restored across a restart, offered only to a chat whose agent already runs. */
  deliverRestoredForHandle(handle: string): Promise<void> {
    offerRestoredMailOnlyToRunningAgent(handle)
    return (
      this.deps.structuredPointerDelivery?.deliverRestoredForHandle(handle) ?? Promise.resolve()
    )
  }

  deliverForTerminal(
    terminal: OrchestrationMailboxTerminal,
    reservedByMailbox?: DeferredReservedTypesByMailbox
  ): void {
    this.notifyForwarded(this.deps.mailboxOwner.routeForeignDirectMessages(terminal))
    for (const mailboxHandle of this.deps.mailboxOwner.resolveAll(terminal)) {
      this.deps.pointerDelivery.deliver(terminal, {
        mailboxHandle,
        reservedTypes: reservedByMailbox?.get(mailboxHandle)
      })
    }
  }

  /** Whether delivery has work for this terminal: a pointer reservation to recover, or unread, undelivered mail no waiter or held batch claims. */
  hasDeliverableMail(
    terminal: OrchestrationMailboxTerminal,
    reservedByMailbox?: DeferredReservedTypesByMailbox
  ): boolean {
    const db = this.deps.getDb()
    return (
      !!db &&
      this.deps.mailboxOwner.resolveAll(terminal).some((mailboxHandle) => {
        const waiters = this.deps.getMessageWaiters(mailboxHandle)
        return (
          // Mirrors deliver(): an unfiltered waiter preempts recovery too.
          !hasUnfilteredOrchestrationWaiter(waiters) &&
          (db.getPendingMailboxPointerMessages(mailboxHandle).length > 0 ||
            selectOrchestrationPointerBatch({
              db,
              mailboxHandle,
              waiters,
              reservedTypes: reservedByMailbox?.get(mailboxHandle),
              excludeRunOwnedDirect: mailboxHandle === terminal.handle
            }).messages.length > 0)
        )
      })
    )
  }

  notifyMessageArrived(handle: string, messageType?: string, escalationId?: string): void {
    const { mailboxHandle, forwarded, directTypes } = this.resolveArrivedMailboxes(handle)
    this.notifyForwarded(forwarded)
    if (!mailboxHandle) {
      return
    }
    const waiters = this.deps.getMessageWaiters(mailboxHandle)
    const arrivedTypes = directTypes ?? (messageType ? [messageType] : undefined)
    const consumers = waiters
      ? [...waiters].filter(
          (waiter) =>
            !arrivedTypes ||
            !waiter.typeFilter ||
            arrivedTypes.some((type) => waiter.typeFilter?.includes(type))
        )
      : []
    if (consumers.length === 0) {
      const reservedTypes = new Set(
        waiters ? [...waiters].flatMap((waiter) => waiter.typeFilter ?? []) : []
      )
      // Let a check awakened in this drain mark its rows read before the push re-reads them.
      queueMicrotask(() => {
        try {
          this.deps.deliverForHandle(mailboxHandle, reservedTypes)
        } catch (error) {
          this.retryFailedNotification(mailboxHandle, escalationId, error)
        }
      })
      return
    }
    this.deps.resolveMessageWaiters(consumers)
  }

  notifyWorkerReport(handle: string, type: string, committedEscalationId?: string): void {
    try {
      this.deps.notifyMessageArrived(handle, type, committedEscalationId)
    } catch (error) {
      this.retryFailedNotification(handle, committedEscalationId, error)
    }
  }

  private retryFailedNotification(mailbox: string, id: string | undefined, error: unknown): void {
    if (!id) {
      throw error
    }
    this.retryEscalation(id, mailbox)
    console.warn('[orchestration] notifying for a worker report failed', id, error)
  }

  escalation(
    id: string,
    mailbox: string,
    admitted: boolean,
    conditions?: EscalationRetryConditions
  ): void {
    if (admitted) {
      this.deps.repointScheduler?.cancelEscalation(id)
    } else {
      this.retryEscalation(id, mailbox, conditions)
    }
  }

  private retryEscalation(
    id: string,
    originalMailbox: string,
    conditions?: EscalationRetryConditions
  ): void {
    const delivery = this.deps.structuredPointerDelivery
    const dbAtFailure = this.deps.getDb()
    const retry = async (refused?: EscalationRetryConditions) => {
      const db = this.deps.getDb()
      const message = db?.getMessageById(id)
      if (
        !db ||
        db !== dbAtFailure ||
        !message ||
        message.read ||
        message.delivered_at ||
        message.type !== 'escalation' ||
        message.delivery_contract !== 'current_delivery'
      ) {
        return false
      }
      const run = db.getRunRaw(message.run_id)
      const mailbox = message.to_handle
      if (
        !run ||
        (!mailbox.startsWith('dispatch:') &&
          !run.coordinator_handle &&
          !run.coordinator_pane_key &&
          !currentRunCoordinatorOrcaSessionId(run))
      ) {
        return false
      }
      if (refused?.release) {
        refused.release()
        refused.release = undefined
      }
      const custody = structuredMailboxCustody(mailbox, db)
      const consumers = [...(this.deps.getMessageWaiters(mailbox) ?? [])].filter(
        (waiter) => !waiter.typeFilter || waiter.typeFilter.includes(message.type)
      )
      if (consumers.length > 0) {
        this.deps.resolveMessageWaiters(consumers)
        return false
      }
      if (custody === 'elsewhere') {
        this.deliverForHandle(mailbox)
        return false
      }
      if (typeof custody === 'object') {
        offerMailToAnyAgent(mailbox)
        return (await delivery?.retryEscalation(db, message, custody)) ?? false
      }
      return custody === 'unverifiable'
    }
    this.deps.repointScheduler?.retryEscalation(
      id,
      (refused) => delivery?.afterPass(originalMailbox, () => retry(refused)) ?? retry(refused),
      conditions
    )
  }

  wakeRoutedMessageWaiters(mailboxHandle: string, types: readonly string[]): void {
    const waiters = [...(this.deps.getMessageWaiters(mailboxHandle) ?? [])]
    if (waiters.length === 0 || types.length === 0) {
      return
    }
    // Snapshot ownership before the routed rows wake and remove their waiters.
    queueMicrotask(() => {
      const liveWaiters = this.deps.getMessageWaiters(mailboxHandle)
      this.deps.resolveMessageWaiters(
        waiters.filter(
          (waiter) =>
            liveWaiters?.has(waiter) &&
            (!waiter.typeFilter || types.some((type) => waiter.typeFilter?.includes(type)))
        )
      )
    })
  }

  retirePty(ptyId: string): void {
    this.deps.pointerDelivery.retirePty(ptyId)
    this.forgetReleasedPointerPty(ptyId)
  }

  /** Also called when PTY records are pruned without an exit callback. */
  forgetReleasedPointerPty(ptyId: string): void {
    try {
      this.deps.getDb()?.forgetReleasedPointerPty(ptyId)
    } catch {
      // Runtime teardown can close the DB before the last PTY exit is handled.
    }
  }

  observeAgentIdle(ptyId: string, cameToRest: boolean): void {
    if (cameToRest) {
      // A title reaching idle ends the take's working stretch even when a hook status lags.
      this.retireTakenPointers(ptyId)
    }
    this.deps.pointerDelivery.observeAgentIdle(ptyId)
  }

  /** A pointer this PTY's agent took no longer covers later mail: it came to rest, or Orca pressed Stop in its turn. */
  retireTakenPointers(ptyId: string): void {
    this.deps.pointerDelivery.retireAgentTake(ptyId)
    try {
      this.deps.getDb()?.retireMailboxPointerTakesForPty(ptyId)
    } catch {
      // Runtime teardown can close the DB before the final PTY frame is drained.
    }
  }

  private resolveArrivedMailboxes(handle: string): {
    mailboxHandle: string | null
    forwarded: RoutedOrchestrationMailbox[]
    directTypes?: string[]
  } {
    if (handle.startsWith('run:') || handle.startsWith('dispatch:')) {
      return { mailboxHandle: handle, forwarded: [] }
    }
    if (!this.deps.getDb()) {
      return { mailboxHandle: handle, forwarded: [] }
    }
    if (!this.deps.hasTerminalHandle(handle)) {
      return this.resolveDetachedMailbox(handle)
    }
    const terminal = this.deps.getTerminalForHandle(handle)
    if (!terminal) {
      return this.resolveDetachedMailbox(handle)
    }
    return {
      mailboxHandle: this.deps.mailboxOwner.resolve(terminal, handle, {
        requireRequestedMail: true
      }),
      forwarded: this.deps.mailboxOwner.routeForeignDirectMessages(terminal)
    }
  }

  private resolveDetachedMailbox(handle: string): {
    mailboxHandle: string | null
    forwarded: RoutedOrchestrationMailbox[]
    directTypes?: string[]
  } {
    const routed = this.deps.mailboxOwner.routeDetachedDirectMessages(
      handle,
      this.deps.getPaneKeyForHandle(handle)
    )
    const directTypes = routed.hasMore
      ? []
      : (this.deps.getDb()?.getUnreadDirectMessageTypes(handle) ?? [])
    return {
      mailboxHandle: directTypes.length > 0 ? handle : null,
      forwarded: routed.mailboxes,
      directTypes
    }
  }

  private notifyForwarded(forwarded: readonly RoutedOrchestrationMailbox[]): void {
    for (const routed of forwarded) {
      for (const messageType of routed.types) {
        this.deps.notifyMessageArrived(routed.mailboxHandle, messageType)
      }
    }
  }
}
