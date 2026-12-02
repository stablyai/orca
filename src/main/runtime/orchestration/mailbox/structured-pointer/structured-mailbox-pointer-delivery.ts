/* eslint-disable max-lines -- delivery pass variants share the same mailbox state machine. */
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
import type { QueuedMessageOwed } from '../../../../native-chat/agent-session-journal/queued-messages/queued-message-consume-error'
import {
  orchestrationMailNotice,
  type AgentMessageSource
} from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { StructuredMailboxParking } from '../structured-mail/structured-mailbox-parking'
import { ownerAdjustedOwed, selectOwnedMail } from '../../structured-mail-owner-narrowing'
import { StructuredMailOverdue } from '../structured-mail/structured-mail-overdue'
import { StructuredMailSettledState } from '../structured-mail/structured-mail-settled-state'
import * as mailCustody from '../structured-mail/structured-mail-custody'
import { settleStructuredMailSends } from '../structured-mail/structured-mail-settlement'

export type StructuredPointerTarget = {
  sessionId: string
  /** Direct peer mail has no Dispatch; that absence must not prevent worker nudges. */
  dispatchId: string | null
}

export class OrchestrationStructuredMailboxPointerDelivery<
  TWaiter extends OrchestrationMessageWaiter
> {
  private readonly runningAgentOnly = new Set<string>()
  private readonly passes = new StructuredMailPasses()
  private readonly parking = new StructuredMailboxParking({
    watchJournal: (sessionId, onActivity) => this.deps.host.watchJournal(sessionId, onActivity),
    onActivity: (sessionId) => this.onJournalActivity(sessionId)
  })

  private readonly authority: mailCustody.StructuredMailAuthority
  private readonly settledState = new StructuredMailSettledState()
  private readonly overdue = new StructuredMailOverdue((mailboxHandle) => {
    this.settledState.invalidate(mailboxHandle)
    this.deliverForHandle(mailboxHandle, undefined, undefined, {
      runningAgentOnly: this.runningAgentOnly.has(mailboxHandle)
    })
  })
  private readonly admission: StructuredMailCardAdmission<TWaiter>
  private readonly burst = new StructuredMailBurstWait({
    idle: (sessionId) => this.deps.host.idle?.(sessionId) ?? Promise.resolve(false),
    redrive: (handle, runningAgentOnly) =>
      this.deliverForHandle(handle, undefined, undefined, { runningAgentOnly })
  })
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
      redeliver: (mailboxHandle) => this.redeliver(mailboxHandle)
    }
  }

  deliverForHandle(
    mailboxHandle: string,
    reservedTypes?: ReadonlySet<string>,
    onSettled?: () => void,
    options?: { runningAgentOnly?: boolean }
  ): boolean {
    if (options?.runningAgentOnly === true) {
      this.runningAgentOnly.add(mailboxHandle)
    } else {
      this.runningAgentOnly.delete(mailboxHandle)
    }
    const target = this.deps.resolveStructuredTarget(mailboxHandle)
    // Earlier sends are settled even when no chat owns the mailbox now; only an owner is sent to.
    if (!target && !mailCustody.hasStructuredMailSends(this.deps.getDb(), mailboxHandle)) {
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
    void this.deliver(mailboxHandle, reservedTypes, options?.runningAgentOnly === true)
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
      void this.deliver(mailboxHandle, parked.reservedTypes, parked.runningAgentOnly).catch(
        () => undefined
      )
    }
  }

  /** Whether a status callback is news to this session's mail; see StructuredMailSettledState. */
  statusChanged(sessionId: string, status: string | null): boolean {
    return this.settledState.statusChanged(
      sessionId,
      status,
      this.deps.host.currentFence(sessionId)
    )
  }

  /** Prune only this recorded session; settlement removes resolver identity and transient nulls also affect siblings. */
  forgetSession(sessionId: string): void {
    this.parking.forget(sessionId)
    this.settledState.forgetSession(sessionId)
    // Settlement can end the Dispatch a card still waits for: this session's mailboxes, by its index.
    try {
      this.withdrawStale(
        this.deps.getDb()?.getStructuredMailSendMailboxesForSession(sessionId) ?? []
      )
    } catch {
      // A database closing under shutdown has no cards left to settle.
    }
  }

  /** Mail a check took, a move re-addressed, or an owner gave up may still wait as a card: delete
   *  those cards so no agent is handed it. Visible cleanup only; the queue asks at handover anyway.
   *  Only the mailboxes the action touched; every one only at startup and reset. */
  withdrawStale(mailboxes?: Iterable<string>): void {
    try {
      for (const handle of mailboxes ?? this.deps.getDb()?.getStructuredMailSendMailboxes() ?? []) {
        this.settledState.invalidate(handle)
        // Cleanup can hand mail back as undelivered, older than any wait has read past.
        this.burst.end(handle)
        this.deliverForHandle(handle)
      }
    } catch {
      // A database closing under shutdown has no cards left to settle.
    }
  }

  /** Read only: the queue asks this choosing and publishing its next card, so it settles nothing. */
  owedNow(
    sessionId: string,
    from: AgentMessageSource,
    db: OrchestrationDb | null,
    claimedDeliveryId?: string
  ): QueuedMessageOwed {
    const owed = this.authority.owedNow(sessionId, from, db, claimedDeliveryId)
    const ids = orchestrationMailNotice(from)?.messages.map(({ messageId }) => messageId) ?? []
    return ownerAdjustedOwed(owed, this.deps.host, sessionId, ids, db)
  }

  private deliver(handle: string, reserved?: ReadonlySet<string>, runningAgentOnly = false) {
    // A send or settle that threw leaves its reservation without a definite answer: the next pass
    // asks about it, under its own id, before choosing newer mail.
    return this.passes.run(
      handle,
      reserved,
      (types) => this.pass(handle, types, runningAgentOnly),
      () => this.forgetSettled(handle),
      runningAgentOnly
    )
  }

  /** No send of the mailbox is left in any chat: nothing about them is kept. */
  private forgetSettled(mailboxHandle: string): void {
    this.runningAgentOnly.delete(mailboxHandle)
    this.settledState.forget(mailboxHandle)
    this.overdue.forget(mailboxHandle)
  }

  private async pass(
    handle: string,
    reserved?: ReadonlySet<string>,
    runningAgentOnly = false
  ): Promise<void> {
    const mailboxHandle = handle
    const reservedTypes = reserved
    const senderSnapshot = this.deps.senderSnapshotReader?.() ?? this.deps.senderSnapshot
    let currentReservedTypes = reservedTypes
    // Each message is offered to each owner once per pass; one it no longer owes waits for an edge.
    const offered = new Set<string>()
    for (;;) {
      const db = this.deps.getDb()
      if (!db) {
        return
      }
      // Earlier sends only when something they wait on moved: a fresh arrival or the next page
      // finds them reserved (stamped delivered), so selection skips them anyway.
      const owner = this.deps.resolveStructuredTarget(mailboxHandle)?.sessionId ?? null
      // Read once per chat per settle, however many of its sends wait.
      const idle = new Map<string, Promise<boolean>>()
      const idleOnce = (sessionId: string) => {
        const read =
          idle.get(sessionId) ??
          (async () =>
            !this.deps.host.mailHeld?.(sessionId) &&
            (await this.deps.host.idle?.(sessionId).catch(() => false)) === true)()
        idle.set(sessionId, read)
        return read
      }
      const { outstanding, resend, released } =
        this.settledState.needsSettling(mailboxHandle, owner) || this.authority.ended(mailboxHandle)
          ? await this.settledState.settle(mailboxHandle, owner, () =>
              settleStructuredMailSends({
                db,
                mailboxHandle,
                host: this.deps.host,
                cliCommand: this.deps.getCliCommand(),
                repoint: (row) => this.authority.repointOnce(row),
                overdue: {
                  check: async (row, epoch) =>
                    this.overdue.overdue(row, epoch, await idleOnce(row.session_id)),
                  waiting: (rows) => this.overdue.keepOnly(mailboxHandle, rows)
                },
                owed: (sid, ids) =>
                  ownerAdjustedOwed(
                    this.authority.owedTo(sid, mailboxHandle, ids),
                    this.deps.host,
                    sid,
                    ids,
                    db
                  )
              })
            )
          : { outstanding: new Set<string>(), resend: [], released: false }
      if (released) {
        // Mail handed back is undelivered again, possibly older than the wait has read past.
        this.burst.end(mailboxHandle)
      }
      let target = this.deps.resolveStructuredTarget(mailboxHandle)
      if (!target || this.authority.ended(mailboxHandle)) {
        this.burst.end(mailboxHandle)
        if (!mailCustody.hasStructuredMailSends(db, mailboxHandle)) {
          // Nothing of it is left in any chat: no edge is owed to it.
          this.parking.unpark(mailboxHandle)
          this.forgetSettled(mailboxHandle)
        }
        if (released) {
          // Mail a chat gave back goes to whoever owns the mailbox now, a terminal included.
          queueMicrotask(() => this.redeliver(mailboxHandle))
        }
        return
      }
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
        this.parking.park(mailboxHandle, target.sessionId, currentReservedTypes, runningAgentOnly)
        return
      }
      if (await this.burst.holding(db, mailboxHandle, target.sessionId, runningAgentOnly)) {
        this.parkIfStillOwned(
          mailboxHandle,
          target.sessionId,
          currentReservedTypes,
          runningAgentOnly
        )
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
      if (await this.burst.waits(db, mailboxHandle, target.sessionId, batch, runningAgentOnly)) {
        // Its timer redrives this mailbox, as does the chat starting a turn or mail that needs action.
        this.parkIfStillOwned(
          mailboxHandle,
          target.sessionId,
          currentReservedTypes,
          runningAgentOnly
        )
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
        this.parking.park(mailboxHandle, selectedFor, currentReservedTypes, runningAgentOnly)
        return
      }
      // The arrival snapshot protects its first handoff; successors derive live waiter ownership.
      currentReservedTypes = undefined
    }
  }

  /** After an await the owner may be gone (`forgetSession` ran): park only for the owner now. */
  private parkIfStillOwned(
    mailboxHandle: string,
    sessionId: string,
    reservedTypes: ReadonlySet<string> | undefined,
    runningAgentOnly = false
  ): void {
    if (this.deps.resolveStructuredTarget(mailboxHandle)?.sessionId === sessionId) {
      this.parking.park(mailboxHandle, sessionId, reservedTypes, runningAgentOnly)
    } else {
      this.burst.end(mailboxHandle)
      this.parking.unpark(mailboxHandle)
      this.deliverForHandle(mailboxHandle, undefined, undefined, { runningAgentOnly })
    }
  }

  private redeliver(mailboxHandle: string): void {
    ;(this.deps.redeliver ?? ((handle: string) => this.deliverForHandle(handle)))(mailboxHandle)
  }
}
