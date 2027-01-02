/** Chats get each pass's mail as one card, so a burst takes one turn; terminals keep the PTY pointer lane. */

import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'
import { StructuredMailPasses } from './structured-mail-passes'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { OrchestrationMessageWaiter } from '../terminal-pointer/mailbox-pointer-eligibility'
import type { StructuredPointerDeliveryDependencies } from './structured-mailbox-pointer-host-contract'
import { completionReportFollowUp } from '../../workers/reports/report-follow-up-action'
import { StructuredMailBurstWait } from '../structured-mail/structured-mail-coalesce'
import type { StructuredMailCardAdmission } from './structured-mail-card-admission'
import { admitStructuredMailBatch } from './structured-mail-card-batch'
import { StructuredMailWorkingHold } from './structured-mail-working-hold'
import { retryStructuredMessage } from './structured-mail-message-retry'
import { resendStructuredMailCards } from './structured-mail-card-resend'
import type { QueuedMessageOwed } from '../../../../native-chat/agent-session-journal/queued-messages/queued-message-consume-error'
import {
  orchestrationMailNotice,
  type AgentMessageSource
} from '#shared/agent-session/journal/agent-session-message-source'
import { StructuredMailboxParking } from '../structured-mail/structured-mailbox-parking'
import { ownerAdjustedOwed, selectOwnedMail } from '../../structured-mail-owner-narrowing'
import { StructuredMailOverdue } from '../structured-mail/structured-mail-overdue'
import { StructuredMailStartRetry } from '../structured-mail/structured-mail-start-retry'
import { StructuredMailSettledState } from '../structured-mail/structured-mail-settled-state'
import { recheckMailDistroHold } from '../delivery-hold/stopped-distro-mail-hold'
import * as mailCustody from '../structured-mail/structured-mail-custody'
import { settleStructuredMailSends } from '../structured-mail/structured-mail-settlement'

export type { StructuredPointerTarget } from './structured-mailbox-pointer-host-contract'

export class OrchestrationStructuredMailboxPointerDelivery<
  TWaiter extends OrchestrationMessageWaiter
> {
  private readonly passes = new StructuredMailPasses()
  private readonly parking = new StructuredMailboxParking({
    watchJournal: (sessionId, onActivity) => this.deps.host.watchJournal(sessionId, onActivity),
    onActivity: (sessionId) => this.onJournalActivity(sessionId)
  })

  private readonly authority: mailCustody.StructuredMailAuthority
  private readonly sends = () => this.deps.getDb()?.structuredMailSends
  private readonly settledState = new StructuredMailSettledState()
  private readonly overdue: StructuredMailOverdue
  private readonly startRetry: StructuredMailStartRetry
  private readonly admission: StructuredMailCardAdmission<TWaiter>
  private readonly burst = new StructuredMailBurstWait({
    getDb: () => this.deps.getDb(),
    idle: (sessionId) => this.deps.host.idle?.(sessionId) ?? Promise.resolve(false),
    redrive: (mailboxHandle) => this.deliverForHandle(mailboxHandle)
  })
  readonly retryMessage = retryStructuredMessage({
    getAdmission: () => this.admission,
    passes: this.passes,
    parking: this.parking,
    failed: (mailbox) => this.forgetSettled(mailbox)
  })
  readonly afterPass = this.passes.afterPass
  private readonly hold = new StructuredMailWorkingHold(() => this.admission, this.parking)

  constructor(private readonly deps: StructuredPointerDeliveryDependencies<TWaiter>) {
    const { getDb, resolveStructuredTarget: resolve, host, startRetryDelaysMs } = deps
    this.authority = new mailCustody.StructuredMailAuthority({ ...deps, resolve })
    this.overdue = new StructuredMailOverdue(this.recheck, getDb)
    this.startRetry = new StructuredMailStartRetry(this.recheck, startRetryDelaysMs, host, getDb)
    this.admission = {
      deps,
      authority: this.authority,
      replyFollowUp: (db, message, sessionId) =>
        deps.replyFollowUp?.(db, message, sessionId) ?? completionReportFollowUp(db, message),
      redeliver: (mailboxHandle) => this.redeliver(mailboxHandle),
      recheck: this.recheck,
      startRetry: this.startRetry,
      onQueued: this.hold.onQueued
    }
  }

  private readonly recheck = (mailboxHandle: string) => {
    this.settledState.invalidate(mailboxHandle)
    this.deliverForHandle(mailboxHandle)
    return 'park' as const
  }

  deliverForHandle(
    mailboxHandle: string,
    reservedTypes?: ReadonlySet<string>,
    onSettled?: () => void
  ): boolean {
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
    void this.deliver(mailboxHandle, reservedTypes)
      .catch(() => undefined)
      .finally(onSettled)
    return target !== null
  }

  retryReminder(handle: string, id: string): Promise<void> {
    return this.afterPass(handle, async () => {
      const db = this.deps.getDb()
      const message = db?.inbox.getMessageById(id)
      const target = this.deps.resolveStructuredTarget(handle)
      if (
        db &&
        target &&
        message?.to_handle === handle &&
        message.from_handle === BOT_ITEM_MAIL_SENDER &&
        message.type === 'status' &&
        !message.delivered_at
      ) {
        await this.retryMessage(db, message, target)
      }
    })
  }

  async deliverReminder(handle: string, reserved: ReadonlySet<string>): Promise<boolean> {
    return this.deps.resolveStructuredTarget(handle)
      ? this.deliver(handle, reserved).then(() => true)
      : false
  }

  /** Re-settle a mailbox for restored-mail redrive and wait until its pass and any queued rerun finish. */
  deliverRestoredForHandle(mailboxHandle: string): Promise<void> {
    this.settledState.invalidate(mailboxHandle)
    this.deliverForHandle(mailboxHandle)
    return this.passes.whenIdle(mailboxHandle)
  }

  /** The chat a pass would hand this mailbox's mail to now: it owns the mailbox, is attached, still
   *  has its workspace, and isn't holding agent mail. Null when a pass would park it instead. */
  receiving(mailboxHandle: string): string | null {
    const id = this.deps.resolveStructuredTarget(mailboxHandle)?.sessionId
    const { host } = this.deps
    return id &&
      host.currentFence(id) !== null &&
      !host.chatGone?.(id) &&
      !host.mailHeld?.(id, mailboxHandle)
      ? id
      : null
  }

  /** A pass is handing this mailbox's mail to its chat now: what it sends isn't in the chat's
   *  journal yet. Ends with the pass, however it ends. */
  handingOver = (mailboxHandle: string): boolean => this.passes.has(mailboxHandle)

  /** Retry mail parked on this session's settlement or reattach journal edge. */
  onJournalActivity(sessionId: string): void {
    // The watch stays through its own redrive: only a move, or the last obligation ending, ends it.
    for (const [mailboxHandle, parked] of this.parking.parkedFor(sessionId)) {
      this.settledState.invalidate(mailboxHandle)
      void this.deliver(mailboxHandle, parked.reservedTypes).catch(() => undefined)
    }
  }

  /** Whether a status callback is news to this session's mail; see StructuredMailSettledState. */
  statusChanged(sessionId: string, status: string | null): boolean {
    const fence = this.deps.host.currentFence(sessionId)
    // Only an agent that actually came up again releases a start that could not succeed.
    const changed = this.settledState.statusChanged(sessionId, status, fence)
    this.startRetry.statusEdge(sessionId, changed, fence)
    return changed
  }

  /** Prune only this recorded session; settlement removes resolver identity and transient nulls also affect siblings. */
  forgetSession(sessionId: string): void {
    this.hold.forgetSession(sessionId)
    this.parking.forget(sessionId)
    this.settledState.forgetSession(sessionId)
    this.startRetry.forgetSession(sessionId)
    recheckMailDistroHold(sessionId)
    // Settlement can end the Dispatch a card still waits for: this session's mailboxes, by its index.
    try {
      this.withdrawStale(this.sends()?.getStructuredMailSendMailboxesForSession(sessionId) ?? [])
    } catch {
      // A database closing under shutdown has no cards left to settle.
    }
  }

  /** Mail a check took, a move re-addressed, or an owner gave up may still wait as a card: delete
   *  those cards so no agent is handed it. Visible cleanup only; the queue asks at handover anyway.
   *  Only the mailboxes the action touched; every one only at startup and reset. */
  withdrawStale(mailboxes?: Iterable<string>): void {
    try {
      for (const handle of mailboxes ?? this.sends()?.getStructuredMailSendMailboxes() ?? []) {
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
    const notice = orchestrationMailNotice(from)
    const ids = notice?.messages.map(({ messageId }) => messageId) ?? []
    const { narrowBatch, ownerHoldsMail: mailHeld } = this.deps.host
    return ownerAdjustedOwed(owed, { narrowBatch, mailHeld }, sessionId, ids, db, notice?.mailbox)
  }

  private deliver(mailboxHandle: string, reservedTypes?: ReadonlySet<string>): Promise<void> {
    // A send or settle that threw leaves its reservation without a definite answer: the next pass
    // asks about it, under its own id, before choosing newer mail.
    return this.passes.run(
      mailboxHandle,
      reservedTypes,
      (types) => this.pass(mailboxHandle, types),
      () => this.forgetSettled(mailboxHandle)
    )
  }

  /** No send of the mailbox is left in any chat: nothing about them is kept. */
  private forgetSettled(mailboxHandle: string): void {
    this.hold.forget(mailboxHandle)
    this.settledState.forget(mailboxHandle)
    this.overdue.forget(mailboxHandle)
    this.startRetry.forget(mailboxHandle)
  }

  private async pass(mailboxHandle: string, reservedTypes?: ReadonlySet<string>): Promise<void> {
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
      if (owner) {
        await this.deps.host.checkDistro?.(owner, mailboxHandle, () => this.recheck(mailboxHandle))
      }
      const { outstanding, resend, released } =
        this.settledState.needsSettling(mailboxHandle, owner) || this.authority.ended(mailboxHandle)
          ? await this.settledState.settle(mailboxHandle, owner, () =>
              settleStructuredMailSends({
                db,
                mailboxHandle,
                host: this.deps.host,
                repoint: (row) => this.authority.repointOnce(row),
                overdue: this.overdue.forMailbox(mailboxHandle, this.deps.host),
                retryRejected: this.startRetry.forMailbox(mailboxHandle, owner),
                owed: (sid, ids) =>
                  ownerAdjustedOwed(
                    this.authority.owedTo(sid, mailboxHandle, ids),
                    this.deps.host,
                    sid,
                    ids,
                    db,
                    mailboxHandle
                  )
              })
            )
          : // Not settled this pass: what is still in the chat is unknown here.
            { outstanding: undefined, resend: [], released: false }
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
      // Rows sent as one card are made again as one card. A chat that cannot start, or whose retry
      // budget is still pending, waits for its next edge.
      if (
        this.startRetry.held(mailboxHandle, target.sessionId) ||
        (await resendStructuredMailCards(
          this.admission,
          db,
          mailboxHandle,
          target,
          this.deps.host.mailHeld?.(target.sessionId, mailboxHandle) ? [] : resend,
          senderSnapshot
        )) === 'park'
      ) {
        this.parking.park(mailboxHandle, target.sessionId, currentReservedTypes)
        return
      }
      const selectedFor = target.sessionId
      const selection: Parameters<typeof selectOwnedMail>[1] = {
        db,
        mailboxHandle,
        reservedTypes: currentReservedTypes,
        sessionId: selectedFor,
        offerable: (message) =>
          !outstanding?.has(message.id) && !offered.has(`${message.id}:${selectedFor}`)
      }
      // A working chat holds later mail behind the mailbox's waiting card (an escalation goes past
      // it at once); an idle one may hold an FYI burst a moment.
      const hold = await this.hold.check(target, selection, offered, senderSnapshot, outstanding)
      if (hold.held || (await this.burst.holding(db, mailboxHandle, selectedFor))) {
        this.parkIfStillOwned(mailboxHandle, selectedFor, currentReservedTypes)
        return
      }
      const batch = await selectOwnedMail(this.deps, selection)
      if (!batch?.length) {
        if (!batch || this.settledState.needsSettling(mailboxHandle, target.sessionId)) {
          continue
        }
        this.burst.end(mailboxHandle)
        if (mailCustody.hasStructuredMailSends(db, mailboxHandle)) {
          // Cards still in the chat: their handover or deletion is read on this session's next edge.
          this.parking.park(mailboxHandle, target.sessionId, currentReservedTypes)
        } else {
          this.parking.unpark(mailboxHandle)
          this.forgetSettled(mailboxHandle)
        }
        return
      }
      const idle = await this.hold.idleNow(mailboxHandle, selectedFor, batch.length, hold.idle)
      if (await this.burst.waits(db, mailboxHandle, target.sessionId, batch, idle)) {
        // Its timer redrives this mailbox, as does the chat starting a turn or mail that needs action.
        this.parkIfStillOwned(mailboxHandle, target.sessionId, currentReservedTypes)
        return
      }
      // A takeover or release since selection: the next pass selects it under the new owner's rules.
      target = this.deps.resolveStructuredTarget(mailboxHandle)
      if (target?.sessionId !== selectedFor) {
        continue
      }
      // Parked first, so a send that throws is retried on this session's next journal edge.
      this.parking.park(mailboxHandle, selectedFor, currentReservedTypes)
      const step = await admitStructuredMailBatch(
        this.admission,
        db,
        mailboxHandle,
        target,
        batch,
        senderSnapshot,
        async () => (await this.deps.host.idle?.(selectedFor)) === true,
        () => this.deps.resolveStructuredTarget(mailboxHandle)?.sessionId === selectedFor,
        // Only what a card carried is offered: the rest stays unread for the next pass.
        { idleNow: idle, attempted: ({ id }) => offered.add(`${id}:${selectedFor}`) }
      )
      if (step === 'park') {
        // An edge during the send may have taken the entry; the refusal still waits for the next one.
        this.parking.park(mailboxHandle, selectedFor, currentReservedTypes)
        return
      }
      // The arrival snapshot protects its first handoff; successors derive live waiter ownership.
      currentReservedTypes = undefined
    }
  }

  /** After an await the owner may be gone (`forgetSession` ran): park only for the owner now. */
  private parkIfStillOwned(handle: string, sessionId: string, types?: ReadonlySet<string>): void {
    if (this.deps.resolveStructuredTarget(handle)?.sessionId === sessionId) {
      this.parking.park(handle, sessionId, types)
    } else {
      this.burst.end(handle)
      this.parking.unpark(handle)
      this.deliverForHandle(handle)
    }
  }

  private redeliver(mailboxHandle: string): void {
    ;(this.deps.redeliver ?? ((handle: string) => this.deliverForHandle(handle)))(mailboxHandle)
  }
}
