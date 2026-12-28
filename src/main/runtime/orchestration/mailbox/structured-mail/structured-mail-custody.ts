/** Whether a chat still owes an orchestration message it was sent, and what became of each send. */

import type { OrchestrationDb } from '../../db/orchestration-db'
import type { StructuredMailSendRow } from '../../db/messages/structured-mail-send-store'
import type { StructuredMailboxPointerHost } from '../structured-pointer/structured-mailbox-pointer-host-contract'
import type { StructuredPointerTarget } from '../structured-pointer/structured-mailbox-pointer-delivery'
import { structuredMailboxCustody } from '../routing/structured-session-mail-target'
import { runLifecycleWriteTransaction } from '../../db/lifecycle-write-transaction-runner'
import { answerMailForChat, noteChatReadAnswer } from '../../db/owner-messages/owner-answer-reveal'
import { structuredTaskOwed } from './structured-task-owed'
import { structuredMailWasDeliveredWhole } from './structured-mail-whole'
import type { JournalMailObservation } from '../../../../native-chat/agent-session-journal/submissions/journal-mail-observation'
import { reconcileLifecycleMessage } from '../../workers/lifecycle/lifecycle-reconciliation'
import type { QueuedMessageOwed } from '../../../../native-chat/agent-session-journal/queued-messages/queued-message-consume-error'
import { sessionMailTaker } from '../../db/messages/mail-taker'
import {
  orchestrationMailNotice,
  type AgentMessageSource
} from '../../../../../shared/agent-session/journal/agent-session-message-source'
import {
  AGENT_SESSION_MAX_NEW_OPERATION_AGE_MS,
  AGENT_SESSION_OPERATION_TOMBSTONE_MARGIN_MS,
  parseAgentSessionOperationTimestamp
} from '../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'

/** A recorded send made again: under the same id when it was never admitted, or under a new one
 *  after a proven rejection and a later turn or /clear. */
/** `probe`: a transient failure's due wave; only its oldest card is sent. */
export type StructuredMailResend = { row: StructuredMailSendRow; renew: boolean; probe?: true }

/** The host admits a new id only this young; past it a resend of a never-admitted send renews it. */
const REUSABLE_OPERATION_AGE_MS =
  AGENT_SESSION_MAX_NEW_OPERATION_AGE_MS - AGENT_SESSION_OPERATION_TOMBSTONE_MARGIN_MS

/** A mailbox nothing can own again: its Dispatch settled or is gone, or its Run is gone. */
export function structuredMailboxEnded(
  mailboxHandle: string,
  db: OrchestrationDb | null | undefined
): boolean {
  if (mailboxHandle.startsWith('dispatch:')) {
    const status = db?.dispatches.getDispatchContextById(
      mailboxHandle.slice('dispatch:'.length)
    )?.status
    return status !== 'pending' && status !== 'dispatched'
  }
  return mailboxHandle.startsWith('run:') && !db?.runs.getRun(mailboxHandle.slice('run:'.length))
}

/** The one authority every handover asks: whether this session may still be handed this mail now.
 *  Only a readable fact decides it is no longer owed; a fact that cannot be read holds it. */
export function structuredMailOwed(input: {
  db: OrchestrationDb
  sessionId: string
  mailboxHandle: string
  messageIds: readonly string[]
  resolve: (mailboxHandle: string) => StructuredPointerTarget | null
  /** Why no chat resolves: someone else holds it, or that cannot be read now. */
  unresolved: (mailboxHandle: string) => 'elsewhere' | 'unverifiable'
  ended: (mailboxHandle: string) => boolean
  claimedDeliveryId?: string
}): QueuedMessageOwed {
  const { db, mailboxHandle } = input
  try {
    const delivery = db.mailboxDeliveries.getOutstandingMailboxDelivery(mailboxHandle)
    const held = delivery?.id === input.claimedDeliveryId ? undefined : delivery?.messageIds
    // A card is owed only whole: one a check took part of goes back, and the rest is sent again.
    const here =
      input.messageIds.length > 0 &&
      input.messageIds.every(
        (id) => !held?.includes(id) && db.inbox.areUnreadMessages(mailboxHandle, [id])
      )
    if (!here || input.ended(mailboxHandle)) {
      return 'stale'
    }
    const target = input.resolve(mailboxHandle)
    if (target) {
      return target.sessionId === input.sessionId ? 'owed' : 'stale'
    }
    // A terminal, a released worker or another host holds it; a restart still restoring it holds it here.
    return input.unresolved(mailboxHandle) === 'elsewhere' ? 'stale' : 'unavailable'
  } catch {
    return 'unavailable'
  }
}

/** Past this many, the runtime sweeps out pointers it sent again for mail since read. */
const REPOINTED_HELD = 1024

/** Whether a session may be handed mail now, from the mailbox's durable facts. Read only. */
export class StructuredMailAuthority {
  /** Messages a pointer in doubt was sent again for, while this runtime runs. */
  private repointed = new Set<string>()
  private sweepAt = REPOINTED_HELD

  constructor(
    private readonly deps: {
      getDb: () => OrchestrationDb | null
      resolve: (mailboxHandle: string) => StructuredPointerTarget | null
      /** Why no chat resolves a mailbox; read from the database unless a test supplies it. */
      unresolvedCustody?: (mailboxHandle: string) => 'elsewhere' | 'unverifiable'
      /** Whether nothing can own the mailbox again; read from the database unless a test supplies it. */
      mailboxEnded?: (mailboxHandle: string) => boolean
    }
  ) {}

  owedTo(
    sessionId: string,
    mailboxHandle: string,
    messageIds: readonly string[],
    claimedDeliveryId?: string
  ): QueuedMessageOwed {
    const db = this.deps.getDb()
    return db
      ? structuredMailOwed({
          db,
          sessionId,
          mailboxHandle,
          messageIds,
          claimedDeliveryId,
          resolve: this.deps.resolve,
          unresolved: (handle) => this.unresolved(handle),
          ended: (handle) => this.ended(handle)
        })
      : 'unavailable'
  }

  owedNow(
    sessionId: string,
    from: AgentMessageSource,
    db: OrchestrationDb | null,
    claimedDeliveryId?: string
  ): QueuedMessageOwed {
    if (from.orchestration?.message === 'task') {
      return structuredTaskOwed(from.orchestration.dispatchId, db)
    }
    const mail = orchestrationMailNotice(from)
    if (!mail) {
      return 'owed'
    }
    // No orchestration database: nothing can owe this mail any more.
    const ids = mail.messages.map((message) => message.messageId)
    return db ? this.owedTo(sessionId, mail.mailbox, ids, claimedDeliveryId) : 'stale'
  }

  /** One more pointer for a pointer in doubt, once per message while this runtime runs: a restart's
   *  recovery may send one, and it cannot loop. */
  repointOnce(row: StructuredMailSendRow): boolean {
    if (this.repointed.has(row.message_id)) {
      return false
    }
    // Only mail still unread is kept: what was read can't be in doubt again. Sweeping again only once
    // the set doubles keeps the work per pointer constant.
    if (this.repointed.size >= this.sweepAt) {
      this.repointed = unreadAmong(this.deps.getDb(), [...this.repointed])
      this.sweepAt = Math.max(REPOINTED_HELD, 2 * this.repointed.size)
    }
    this.repointed.add(row.message_id)
    return true
  }

  ended(mailboxHandle: string): boolean {
    return (
      this.deps.mailboxEnded?.(mailboxHandle) ??
      structuredMailboxEnded(mailboxHandle, this.deps.getDb())
    )
  }

  /** A resolver that found no chat where the database names one cannot decide. */
  private unresolved(mailboxHandle: string): 'elsewhere' | 'unverifiable' {
    if (this.deps.unresolvedCustody) {
      return this.deps.unresolvedCustody(mailboxHandle)
    }
    const custody = structuredMailboxCustody(mailboxHandle, this.deps.getDb())
    return custody === 'elsewhere' ? 'elsewhere' : 'unverifiable'
  }
}

function unreadAmong(db: OrchestrationDb | null, ids: readonly string[]): Set<string> {
  const unread = new Set<string>()
  for (let at = 0; db && at < ids.length; at += 500) {
    const page = ids.slice(at, at + 500)
    for (const { id } of db.db
      .prepare(
        `SELECT id FROM messages WHERE read = 0 AND id IN (${page.map(() => '?').join(',')})`
      )
      .all(...page)) {
      if (typeof id === 'string') {
        unread.add(id)
      }
    }
  }
  return unread
}

export function hasStructuredMailSends(db: OrchestrationDb | null, mailboxHandle: string): boolean {
  try {
    return db?.structuredMailSends.hasStructuredMailSend(mailboxHandle) ?? false
  } catch {
    // A database closing under shutdown has nothing left to settle.
    return false
  }
}

export async function observeStructuredMailAttempt(
  host: Pick<StructuredMailboxPointerHost, 'observe' | 'observeMail'>,
  row: StructuredMailSendRow
): Promise<JournalMailObservation> {
  return host.observeMail
    ? host.observeMail(row)
    : {
        epoch: '',
        state: await host.observe(row.session_id, row.operation_id),
        body: null,
        withdrawal: 'unknown'
      }
}

/** Every consumer applies the observed outcome to the current exact attempt and current custody. */
export function settleStructuredMailAttempt(
  db: OrchestrationDb,
  row: StructuredMailSendRow,
  observation: JournalMailObservation,
  currentOwed: () => QueuedMessageOwed,
  /** Given by a settling pass or a send's own answer: mail in doubt gets a pointer, and a pointer in
   *  doubt may get one more. Without it (a check, which reads the mail itself) it is left for `check`. */
  repoint?: (row: StructuredMailSendRow) => boolean,
  retryRejected = false
) {
  const decision = { outstanding: false, released: false, resend: false, renew: false, wake: false }
  const current = db.structuredMailSends.getStructuredMailSend(row.mailbox_handle, row.message_id)
  if (
    !current ||
    current.operation_id !== row.operation_id ||
    current.session_id !== row.session_id
  ) {
    return decision
  }
  const owed = currentOwed()
  const state = observation.state
  const taker = sessionMailTaker(row.session_id)
  // Taken whole, so read; or left unread, still with this chat when owed here, else with nobody.
  const retire = (consumed: boolean) =>
    db.structuredMailSends.retireStructuredMailSend(
      row,
      consumed ? { read: true, taker } : { read: false, taker: owed === 'owed' ? taker : null }
    )
  const release = () => {
    decision.released = db.structuredMailSends.releaseStructuredMailSend(row)
  }
  // A pointer or in-doubt send left the mail unread: hold it while custody is unreadable, and tell
  // its owner now when the chat lost the mailbox and can no longer `check` it.
  const retireUnconsumed = () => {
    if (owed === 'unavailable') {
      decision.outstanding = true
      return
    }
    retire(false)
    if (owed === 'stale') {
      db.inbox.markAsUndelivered([row.message_id])
      decision.released = true
    }
  }
  switch (state.kind) {
    case 'accepted': {
      const message = db.inbox.getMessageById(row.message_id)
      if (message) {
        reconcileLifecycleMessage(db, message)
      }
      const corrected = db.inbox.getMessageById(row.message_id)
      if (
        corrected &&
        !corrected.read &&
        structuredMailWasDeliveredWhole(
          row,
          answerMailForChat(db, corrected, row.session_id),
          observation
        )
      ) {
        runLifecycleWriteTransaction(db.db, 'settle_read_mail', () => {
          retire(true)
          noteChatReadAnswer(db, row.message_id, row.session_id)
        })
        break
      }
      retireUnconsumed()
      break
    }
    case 'unknown':
      // In doubt, at a settling pass or a send's own answer, whether the agent got it: point
      // it at the mail, its whole offer kept, so the next card names it and `check` reads it, never the
      // content again. A pointer in doubt is sent once more, as the caller bounds it.
      if (
        repoint &&
        owed === 'owed' &&
        (db.inbox.getMessageById(row.message_id)?.whole_offer_operation_id === row.operation_id ||
          repoint(row))
      ) {
        decision.released = db.structuredMailSends.releaseStructuredMailSend(row, true)
        break
      }
      retireUnconsumed()
      break
    case 'refused':
      release()
      break
    case 'rejected':
      if (state.cancelled) {
        db.structuredMailSends.retireStructuredMailSend(row, { read: false, taker: null })
      } else if (owed === 'stale') {
        release()
      } else {
        decision.outstanding = true
        decision.resend = (state.recovered || retryRejected) && owed === 'owed'
        decision.renew = true
      }
      break
    case 'withdrawn':
      if (
        observation.withdrawal === 'system' ||
        (observation.withdrawal === 'person' && owed === 'stale')
      ) {
        release()
      } else if (observation.withdrawal === 'person' && owed === 'owed') {
        // The person removed it before the agent read it.
        db.structuredMailSends.retireStructuredMailSend(row, {
          read: true,
          taker: { kind: 'dropped', why: 'withdrawn' }
        })
      } else {
        decision.outstanding = true
      }
      break
    case 'absent':
      if (owed === 'stale') {
        release()
      } else {
        decision.outstanding = true
        decision.resend = owed === 'owed'
        decision.renew =
          Date.now() - (parseAgentSessionOperationTimestamp(row.operation_id) ?? 0) >
          REUSABLE_OPERATION_AGE_MS
      }
      break
    case 'waiting':
    case 'unreadable': {
      const unread = db.inbox.getMessageById(row.message_id)
      if (unread && !unread.read && !unread.delivered_at) {
        db.inbox.markAsDelivered([row.message_id], row.mailbox_handle)
      }
      decision.outstanding = true
      decision.wake = owed === 'owed' && state.kind === 'waiting'
      break
    }
  }
  return decision
}
