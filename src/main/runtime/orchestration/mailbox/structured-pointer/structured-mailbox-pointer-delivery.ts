/** Chats get each pass's mail as one card, so a burst takes one turn; terminals keep the PTY pointer lane. */

import { StructuredMailPasses } from './structured-mail-passes'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { OrchestrationMessageWaiter } from '../terminal-pointer/mailbox-pointer-eligibility'
import type { StructuredPointerDeliveryDependencies } from './structured-mailbox-pointer-host-contract'
import { completionReportFollowUp } from '../../workers/reports/report-follow-up-action'
import { StructuredMailBurstWait } from '../structured-mail/structured-mail-coalesce'
import type { StructuredMailCardAdmission } from './structured-mail-card-admission'
import { admitStructuredMailBatch } from './structured-mail-card-batch'
import { retryStructuredEscalation } from './structured-mail-escalation-retry'
import { resendStructuredMailCards } from './structured-mail-card-resend'
import {
  createMailboxParkingOwner,
  StructuredMailboxParking
} from '../structured-mail/structured-mailbox-parking'
import { selectOwnedMail } from '../../structured-mail-owner-narrowing'
import { StructuredMailOverdue } from '../structured-mail/structured-mail-overdue'
import {
  StructuredMailSettledState,
  type StructuredMailStatus
} from '../structured-mail/structured-mail-settled-state'
import * as mailCustody from '../structured-mail/structured-mail-custody'
import {
  mailboxSettledStateActions,
  settleStructuredMailbox,
  structuredMailboxOwedNow,
  type StructuredMailboxOwedArgs
} from './structured-mailbox-settlement'

export type StructuredPointerTarget = {
  sessionId: string
  /** Direct peer mail has no Dispatch; that absence must not prevent worker nudges. */
  dispatchId: string | null
}

export class OrchestrationStructuredMailboxPointerDelivery<
  TWaiter extends OrchestrationMessageWaiter
> {
  private readonly passes = new StructuredMailPasses()
  private readonly parking = new StructuredMailboxParking({
    watchJournal: (sessionId, onActivity) => this.deps.host.watchJournal(sessionId, onActivity),
    onActivity: (sessionId) => this.onJournalActivity(sessionId)
  })

  private readonly authority: mailCustody.StructuredMailAuthority
  private readonly settledState = new StructuredMailSettledState()
  private readonly overdue = new StructuredMailOverdue((mailboxHandle) => {
    this.settledState.invalidate(mailboxHandle)
    this.deliverForHandle(mailboxHandle, undefined, undefined, true)
  })
  private readonly admission: StructuredMailCardAdmission<TWaiter>
  private readonly burst = new StructuredMailBurstWait({
    idle: (sessionId) => this.deps.host.idle?.(sessionId) ?? Promise.resolve(false),
    redrive: (mailboxHandle) => {
      const parked = this.parking.get(mailboxHandle)
      this.deliverForHandle(
        mailboxHandle,
        parked?.reservedTypes,
        undefined,
        parked?.runningAgentOnly ?? true
      )
    }
  })
  private readonly parkIfStillOwned = createMailboxParkingOwner(
    this.parking,
    this.burst,
    (handle) => this.deps.resolveStructuredTarget(handle)?.sessionId ?? null,
    (handle) => this.authority.unresolved(handle) === 'unverifiable',
    (handle, runningAgentOnly) => this.redeliver(handle, runningAgentOnly)
  )
  private readonly settlement = mailboxSettledStateActions(
    () => this.deps.getDb(),
    this.parking,
    this.burst,
    this.settledState,
    (handle) => this.deliverForHandle(handle, undefined, undefined, true)
  )
  readonly withdrawStale = this.settlement.withdrawStale
  readonly forgetSession = this.settlement.forgetSession
  readonly retryEscalation = retryStructuredEscalation({
    getAdmission: () => this.admission,
    passes: this.passes,
    parking: this.parking,
    failed: (mailbox) => this.forgetSettled(mailbox)
  })
  readonly afterPass = this.passes.afterPass

  constructor(private readonly deps: StructuredPointerDeliveryDependencies<TWaiter>) {
    this.authority = new mailCustody.StructuredMailAuthority({
      ...deps,
      resolve: deps.resolveStructuredTarget
    })
    this.admission = {
      deps,
      authority: this.authority,
      replyFollowUp: (db, message, sessionId) =>
        deps.replyFollowUp?.(db, message, sessionId) ?? completionReportFollowUp(db, message),
      redeliver: (mailboxHandle, runningAgentOnly) =>
        this.redeliver(mailboxHandle, runningAgentOnly)
    }
  }

  deliverForHandle(
    mailboxHandle: string,
    reservedTypes?: ReadonlySet<string>,
    onSettled?: () => void,
    runningAgentOnly = false
  ): boolean {
    const target = this.deps.resolveStructuredTarget(mailboxHandle)
    // Earlier sends are settled even when no chat owns the mailbox now; only an owner is sent to.
    if (!target && !mailCustody.hasStructuredMailSends(this.deps.getDb(), mailboxHandle)) {
      if (this.waitingForBurstOwner(mailboxHandle)) {
        onSettled?.()
        return false
      }
      this.burst.end(mailboxHandle)
      // A still-running pass forgets itself after observing cleanup.
      if (!this.passes.has(mailboxHandle)) {
        this.forgetSettled(mailboxHandle)
        this.parking.unpark(mailboxHandle)
      }
      onSettled?.()
      return false
    }
    // Durable mail stays available to an explicit check or the next settle edge.
    void this.deliver(
      mailboxHandle,
      reservedTypes,
      runningAgentOnly && !this.freshBurstWaiting(mailboxHandle)
    )
      .catch(() => undefined)
      .finally(onSettled)
    return target !== null
  }

  /** The chat a pass would hand this mailbox's mail to now: it owns the mailbox, is attached, and
   *  isn't holding agent mail. Null when a pass would park it instead. */
  receiving(mailboxHandle: string): string | null {
    const id = this.deps.resolveStructuredTarget(mailboxHandle)?.sessionId
    const { host } = this.deps
    return id && host.currentFence(id) !== null && !host.mailHeld?.(id) ? id : null
  }

  /** A pass is handing this mailbox's mail to its chat now: what it sends isn't in the chat's
   *  journal yet. Ends with the pass, however it ends. */
  handingOver = (mailboxHandle: string): boolean => this.passes.has(mailboxHandle)

  /** Retry mail parked on this session's settlement or reattach journal edge. */
  onJournalActivity(sessionId: string): void {
    // The watch stays through its own redrive: only a move, or the last obligation ending, ends it.
    for (const [mailboxHandle, parked] of this.parking.parkedFor(sessionId)) {
      this.settledState.invalidate(mailboxHandle)
      const runningAgentOnly = !this.freshBurstWaiting(mailboxHandle)
      void this.deliver(mailboxHandle, parked.reservedTypes, runningAgentOnly).catch(() => undefined)
    }
  }

  /** Whether a status callback is news to this session's mail; see StructuredMailSettledState. */
  statusChanged(summary: StructuredMailStatus, onReady: () => void): boolean {
    const fence = this.deps.host.currentFence(summary.sessionId)
    return this.settledState.statusChanged(summary, fence, onReady)
  }

  /** Read only: the queue asks this choosing and publishing its next card, so it settles nothing. */
  owedNow = (...args: StructuredMailboxOwedArgs) =>
    structuredMailboxOwedNow(this.authority, this.deps.host, ...args)

  private deliver(
    mailboxHandle: string,
    reservedTypes: ReadonlySet<string> | undefined,
    runningAgentOnly: boolean
  ): Promise<void> {
    // A send or settle that threw leaves its reservation without a definite answer: the next pass
    // asks about it, under its own id, before choosing newer mail.
    return this.passes.run(
      mailboxHandle,
      reservedTypes,
      (types) => this.pass(mailboxHandle, types, runningAgentOnly),
      () => this.forgetSettled(mailboxHandle),
      runningAgentOnly
    )
  }

  /** No send of the mailbox is left in any chat: nothing about them is kept. */
  private forgetSettled(mailboxHandle: string): void {
    this.settledState.forget(mailboxHandle)
    this.overdue.forget(mailboxHandle)
  }

  private async pass(
    mailboxHandle: string,
    reservedTypes: ReadonlySet<string> | undefined,
    runningAgentOnly: boolean
  ): Promise<void> {
    const senderSnapshot = this.deps.senderSnapshotReader?.() ?? this.deps.senderSnapshot
    let currentReservedTypes = reservedTypes
    // Each message is offered to each owner once per pass; one it no longer owes waits for an edge.
    const offered = new Set<string>()
    for (;;) {
      const db = this.deps.getDb()
      if (!db) {
        return
      }
      const settlement = settleStructuredMailbox({
        db,
        mailboxHandle,
        deps: this.deps,
        authority: this.authority,
        settled: this.settledState,
        overdue: this.overdue
      })
      const { outstanding, resend, released } = settlement
        ? await settlement
        : { outstanding: new Set<string>(), resend: [], released: false }
      if (released) {
        // Mail handed back is undelivered again, possibly older than the wait has read past.
        this.burst.rewind(mailboxHandle)
      }
      let target = this.deps.resolveStructuredTarget(mailboxHandle)
      if (!target || this.authority.ended(mailboxHandle)) {
        if (!target && this.waitingForBurstOwner(mailboxHandle)) {
          return
        }
        this.burst.end(mailboxHandle)
        if (!mailCustody.hasStructuredMailSends(db, mailboxHandle)) {
          // Nothing of it is left in any chat: no edge is owed to it.
          this.parking.unpark(mailboxHandle)
          this.forgetSettled(mailboxHandle)
        }
        if (released) {
          // Mail a chat gave back goes to whoever owns the mailbox now, a terminal included.
          queueMicrotask(() => this.redeliver(mailboxHandle, runningAgentOnly))
        }
        return
      }
      // A fresh arrival already waiting on this burst keeps its delivery permission.
      const burstRunningOnly = runningAgentOnly && !this.freshBurstWaiting(mailboxHandle)
      // Rows sent as one card are made again as one card.
      if (
        (await resendStructuredMailCards(
          this.admission,
          db,
          mailboxHandle,
          target,
          this.deps.host.mailHeld?.(target.sessionId) ? [] : resend,
          senderSnapshot,
          runningAgentOnly
        )) === 'park'
      ) {
        this.parkIfStillOwned(mailboxHandle, target.sessionId, currentReservedTypes, burstRunningOnly)
        return
      }
      if (await this.burst.holding(db, mailboxHandle, target.sessionId)) {
        this.parkIfStillOwned(mailboxHandle, target.sessionId, currentReservedTypes, burstRunningOnly)
        return
      }
      const batch = selectOwnedMail(this.deps, {
        db,
        mailboxHandle,
        reservedTypes: currentReservedTypes,
        sessionId: target.sessionId,
        offerable: (message) =>
          !outstanding.has(message.id) && !offered.has(`${message.id}:${target?.sessionId}`)
      })
      const selectedFor = target.sessionId
      if (batch.length === 0) {
        this.burst.end(mailboxHandle)
        if (mailCustody.hasStructuredMailSends(db, mailboxHandle)) {
          // Cards still in the chat: their handover or deletion is read on this session's next edge.
          this.parking.park(mailboxHandle, target.sessionId, currentReservedTypes, runningAgentOnly)
        } else {
          this.parking.unpark(mailboxHandle)
          this.forgetSettled(mailboxHandle)
        }
        return
      }
      if (await this.burst.waits(db, mailboxHandle, target.sessionId, batch)) {
        // Its timer redrives this mailbox, as does the chat starting a turn or mail that needs action.
        this.parkIfStillOwned(mailboxHandle, target.sessionId, currentReservedTypes, runningAgentOnly)
        return
      }
      // A takeover or release since selection: the next pass selects it under the new owner's rules.
      target = this.deps.resolveStructuredTarget(mailboxHandle)
      if (target?.sessionId !== selectedFor) {
        continue
      }
      const fresh = batch.filter((message) => {
        const key = `${message.id}:${selectedFor}`
        if (offered.has(key)) {
          return false
        }
        offered.add(key)
        return true
      })
      // Parked first, so a send that throws is retried on this session's next journal edge.
      this.parking.park(mailboxHandle, selectedFor, currentReservedTypes, runningAgentOnly)
      const step = await admitStructuredMailBatch(
        this.admission,
        db,
        mailboxHandle,
        target,
        fresh,
        senderSnapshot,
        // Folded only into a turn it starts: a working chat takes each card in at its next step.
        async () => (await this.deps.host.idle?.(selectedFor)) === true,
        () => this.deps.resolveStructuredTarget(mailboxHandle)?.sessionId === selectedFor,
        runningAgentOnly
      )
      if (step === 'park') {
        // An edge during the send may have taken the entry; the refusal still waits for the next one.
        this.parkIfStillOwned(mailboxHandle, selectedFor, currentReservedTypes, runningAgentOnly)
        return
      }
      // The arrival snapshot protects its first handoff; successors derive live waiter ownership.
      currentReservedTypes = undefined
    }
  }

  private freshBurstWaiting(mailboxHandle: string): boolean {
    return (
      this.burst.pending(mailboxHandle) &&
      this.parking.get(mailboxHandle)?.runningAgentOnly === false
    )
  }

  private waitingForBurstOwner(mailboxHandle: string): boolean {
    return (
      this.freshBurstWaiting(mailboxHandle) &&
      !this.authority.ended(mailboxHandle) &&
      this.authority.unresolved(mailboxHandle) === 'unverifiable'
    )
  }

  private redeliver(mailboxHandle: string, runningAgentOnly: boolean): void {
    if (this.deps.redeliver) {
      this.deps.redeliver(mailboxHandle, runningAgentOnly)
    } else {
      this.deliverForHandle(mailboxHandle, undefined, undefined, runningAgentOnly)
    }
  }
}
