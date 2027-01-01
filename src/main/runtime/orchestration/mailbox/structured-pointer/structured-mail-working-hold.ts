/** In a working chat, a mailbox's later mail waits behind its one waiting card and then goes folded,
 *  once the chat takes that card in. An escalation goes past the wait at once, as its own card; so
 *  does all urgent mail while Codex writes its answer, which can keep that card waiting for long.
 *  While an Antigravity room seat answers a person's post, only escalations and mail sent as urgent
 *  go in: any mail ends that turn. */

import type { MessageRow } from '../../db/orchestration-records'
import { selectOwnedMail } from '../../structured-mail-owner-narrowing'
import type { SenderSnapshotResolver } from '../senders/agent-message-sender'
import { foldsWhileWorking } from '../structured-mail/structured-mail-coalesce'
import type { StructuredMailboxParking } from '../structured-mail/structured-mailbox-parking'
import * as mailCustody from '../structured-mail/structured-mail-custody'
import type { OrchestrationMessageWaiter } from '../terminal-pointer/mailbox-pointer-eligibility'
import {
  admitStructuredMailCard,
  type StructuredMailCardAdmission
} from './structured-mail-card-admission'
import type { StructuredPointerTarget } from './structured-mailbox-pointer-delivery'

type Selection = Parameters<typeof selectOwnedMail>[1]

/** `urgentOnly` counts every question as urgent; here a plain one waits for the person's answer. */
function sentUrgent(db: Selection['db'], { id }: Pick<MessageRow, 'id'>): boolean {
  const mail = db.inbox.getMessageById(id)
  return mail?.type === 'escalation' || mail?.priority === 'urgent'
}

export class StructuredMailWorkingHold<TWaiter extends OrchestrationMessageWaiter> {
  /** Per mailbox: the card with mail other than escalations that the chat's queue last took. */
  private readonly ordinaryCard = new Map<string, { sessionId: string; operationId: string }>()
  /** Mailboxes whose waiting card, from before this process, has been looked for once. */
  private readonly coldProbed = new Set<string>()

  constructor(
    private readonly admission: () => StructuredMailCardAdmission<TWaiter>,
    private readonly parking: StructuredMailboxParking
  ) {}

  onQueued = (
    mailboxHandle: string,
    sessionId: string,
    operationId: string,
    card: readonly MessageRow[]
  ): void => {
    // A card of escalations alone holds nothing: escalations go past the wait.
    if (foldsWhileWorking(mailboxHandle) && card.some(({ type }) => type !== 'escalation')) {
      this.ordinaryCard.set(mailboxHandle, { sessionId, operationId })
    }
  }

  forget(mailboxHandle: string): void {
    this.ordinaryCard.delete(mailboxHandle)
    this.coldProbed.delete(mailboxHandle)
  }

  /** Before the parking forgets the session, while it still names the session's mailboxes: a card
   *  is queued only with its mailbox parked, and an entry for a mailbox since moved is dropped at
   *  its next check. */
  forgetSession(sessionId: string): void {
    for (const [mailboxHandle] of this.parking.parkedFor(sessionId)) {
      this.coldProbed.delete(mailboxHandle)
      if (this.ordinaryCard.get(mailboxHandle)?.sessionId === sessionId) {
        this.ordinaryCard.delete(mailboxHandle)
      }
    }
  }

  /** The earlier cards to send again now: none while the chat holds agent mail. While a person's
   *  turn keeps mail out, only one that carries urgent mail; the others stay reserved, and the
   *  turn's end settles them again. */
  async resendable(
    db: Selection['db'],
    mailboxHandle: string,
    { sessionId }: StructuredPointerTarget,
    resend: readonly mailCustody.StructuredMailResend[],
    reservedTypes: Selection['reservedTypes']
  ): Promise<readonly mailCustody.StructuredMailResend[]> {
    if (this.admission().deps.host.mailHeld?.(sessionId, mailboxHandle)) {
      return []
    }
    if (resend.length === 0 || !(await this.keptOut({ mailboxHandle, sessionId, reservedTypes }))) {
      return resend
    }
    const urgent = new Set(
      resend.flatMap(({ row }) =>
        sentUrgent(db, { id: row.message_id }) ? [row.operation_id] : []
      )
    )
    return resend.filter(({ row }) => urgent.has(row.operation_id))
  }

  private async keptOut({
    mailboxHandle,
    sessionId,
    reservedTypes
  }: Pick<Selection, 'mailboxHandle' | 'sessionId' | 'reservedTypes'>): Promise<boolean> {
    const { host } = this.admission().deps
    if (!(await host.turnKeepsMailOut?.(sessionId))) {
      return false
    }
    this.parking.park(mailboxHandle, sessionId, reservedTypes)
    // Read again once parked: a turn that ended before the watch began gave it no edge.
    return (await host.turnKeepsMailOut?.(sessionId)) === true
  }

  /** Held: later mail waits, and any escalation has gone. Otherwise `idle` if it was read. */
  async check(
    target: StructuredPointerTarget,
    selection: Selection,
    offered: Set<string>,
    senderSnapshot: SenderSnapshotResolver,
    /** What this pass's settlement left in the chat; undefined when it did not settle. */
    outstanding: ReadonlySet<string> | undefined
  ): Promise<{ held: boolean; idle?: boolean }> {
    const { mailboxHandle, sessionId, db } = selection
    const { host } = this.admission().deps
    const keptOut = await this.keptOut(selection)
    await this.seed(selection, outstanding)
    const card = this.ordinaryCard.get(mailboxHandle)
    if (!card && !keptOut) {
      return { held: false }
    }
    const idle = card?.sessionId === sessionId ? await this.idle(sessionId) : undefined
    if (
      keptOut ||
      (card && idle === false && (await host.waitingCard?.(sessionId, card.operationId)))
    ) {
      const passing = await selectOwnedMail(this.admission().deps, {
        ...selection,
        ...(keptOut
          ? {
              urgentOnly: true,
              offerable: (mail) => selection.offerable(mail) && sentUrgent(db, mail)
            }
          : host.writingAnswer?.(sessionId)
            ? { urgentOnly: true }
            : { types: ['escalation'] })
      })
      for (const message of passing ?? []) {
        offered.add(`${message.id}:${sessionId}`)
        const step = await admitStructuredMailCard(
          this.admission(),
          db,
          mailboxHandle,
          target,
          [message],
          senderSnapshot
        )
        if (step === 'park') {
          break
        }
      }
      // A question's card went in at once: the earlier card is still the one that waits.
      if (passing && card) {
        this.ordinaryCard.set(mailboxHandle, card)
      }
      return { held: true }
    }
    // An idle chat takes its waiting card next; one that reads idle while paused must not strand mail.
    if (idle !== true) {
      this.ordinaryCard.delete(mailboxHandle)
    }
    return { held: false, idle }
  }

  /** The chat's state for a batch, read once: `check`'s read, or none for a lone message or a
   *  mailbox that never folds while working, where it cannot change the card. */
  async idleNow(
    mailboxHandle: string,
    sessionId: string,
    size: number,
    idle: boolean | undefined
  ): Promise<boolean | undefined> {
    return idle ?? (size > 1 && foldsWhileWorking(mailboxHandle) ? this.idle(sessionId) : undefined)
  }

  private async idle(sessionId: string): Promise<boolean> {
    return (await this.admission().deps.host.idle?.(sessionId)) === true
  }

  /** Once per mailbox after a restart: find its ordinary card still waiting in the chat. */
  private async seed(selection: Selection, outstanding: ReadonlySet<string> | undefined) {
    const { db, mailboxHandle, sessionId, reservedTypes } = selection
    if (
      !foldsWhileWorking(mailboxHandle) ||
      this.coldProbed.has(mailboxHandle) ||
      this.ordinaryCard.has(mailboxHandle)
    ) {
      return
    }
    this.coldProbed.add(mailboxHandle)
    // Settled just now with nothing left in the chat: no card waits from before.
    if (outstanding?.size === 0 || !mailCustody.hasStructuredMailSends(db, mailboxHandle)) {
      return
    }
    // Watched first, so a handover during the probe still redrives the mailbox.
    this.parking.park(mailboxHandle, sessionId, reservedTypes)
    const ordinary = new Set<string>()
    for (const row of db.structuredMailSends.getStructuredMailSends(mailboxHandle)) {
      if (
        row.session_id === sessionId &&
        db.inbox.getMessageById(row.message_id)?.type !== 'escalation'
      ) {
        ordinary.add(row.operation_id)
      }
    }
    for (const operationId of ordinary) {
      if (await this.admission().deps.host.waitingCard?.(sessionId, operationId)) {
        this.ordinaryCard.set(mailboxHandle, { sessionId, operationId })
        return
      }
    }
  }
}
