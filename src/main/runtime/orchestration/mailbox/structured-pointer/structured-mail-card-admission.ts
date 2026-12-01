/** Hand a chat one card for a pass's mail: one operation id, a reservation per message. */

import type { MessageRow } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { SenderSnapshotResolver } from '../senders/agent-message-sender'
import {
  shouldReleaseOrchestrationPointer,
  type OrchestrationMessageWaiter
} from '../terminal-pointer/mailbox-pointer-eligibility'
import {
  mintAgentSessionOperationId,
  structuredMailCardIdOf,
  structuredMailCardMemberId
} from './structured-pointer-operation-id'
import type {
  StructuredMailFollowUp,
  StructuredPointerDeliveryDependencies
} from './structured-mailbox-pointer-host-contract'
import { structuredMailCardBody } from '../structured-mail/structured-mail-batch'
import type { StructuredMailSendRow } from '../../db/messages/structured-mail-send-store'
import type { QueuedMessageOwed } from '../../../../native-chat/agent-session-journal/queued-messages/queued-message-consume-error'
import type { AgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import * as mailCustody from '../structured-mail/structured-mail-custody'
import { BOT_ITEM_MAIL_SENDER } from '../../../../../shared/bots/bot-item-mail-sender'
import { botItemMailImageBlocks } from '../structured-mail/bot-item-mail-images'
import type { StructuredPointerTarget } from './structured-mailbox-pointer-delivery'
import { readReportItems, startItemReads, withItemReads } from './structured-mail-report-items'
import { isFyi } from '../structured-mail/structured-mail-coalesce'

export type StructuredMailAdmitStep = 'next' | 'park' | 'split'

export type StructuredMailCardAdmission<TWaiter extends OrchestrationMessageWaiter> = {
  deps: StructuredPointerDeliveryDependencies<TWaiter>
  authority: mailCustody.StructuredMailAuthority
  replyFollowUp: StructuredMailFollowUp
  redeliver: (mailboxHandle: string) => void
  parkAdditional?: (mailboxHandle: string, sessionId: string) => void
}

function isResend(
  input: readonly MessageRow[] | readonly mailCustody.StructuredMailResend[]
): input is readonly mailCustody.StructuredMailResend[] {
  return input.length > 0 && 'row' in input[0]!
}

/** One card for these messages, each with its own reservation, under the card's one operation id once
 *  the chat has it.
 *  `again`: rows of an earlier card, made again. 'split' when they don't fit one card.
 *  A session whose agent is not running needs nothing first: an accepted send starts it. */
export async function admitStructuredMailCard<TWaiter extends OrchestrationMessageWaiter>(
  ctx: StructuredMailCardAdmission<TWaiter>,
  db: OrchestrationDb,
  mailboxHandle: string,
  target: StructuredPointerTarget,
  input: readonly MessageRow[] | readonly mailCustody.StructuredMailResend[],
  senderSnapshot: SenderSnapshotResolver,
  delegatedFromSessionId?: string | null,
  onAdmitted?: (operationId: string, members: readonly MessageRow[]) => void
): Promise<StructuredMailAdmitStep> {
  const sessionId = target.sessionId
  const again = isResend(input) ? input : null
  const members = (
    isResend(input)
      ? input.flatMap(({ row }) => db.getMessageById(row.message_id) ?? [])
      : [...input]
  ).toSorted((a, b) => a.sequence - b.sequence)
  if (members.length === 0) {
    return 'next'
  }
  // Read before the fence, so a slow item read cannot leave the send a stale one; it never stops the send.
  const reportItems = await readReportItems(ctx, db, members)
  const fence = ctx.deps.host.currentFence(sessionId)
  if (fence === null) {
    return 'park'
  }
  const render = {
    db,
    mailboxHandle,
    ...target,
    cliCommand: ctx.deps.getCliCommand(),
    senderSnapshot,
    conversationPlace: (from: AgentMessageSource) =>
      ctx.deps.conversationPlace?.(sessionId, from) ?? null
  }
  // Re-read after the awaits above: a message offered whole under another send (one in doubt, or
  // another chat's) is never offered whole again, only pointed at.
  const current = members.map((message) => db.getMessageById(message.id) ?? message)
  const offered = current.map(
    (message) =>
      message.whole_offer_operation_id != null &&
      message.whole_offer_operation_id !==
        again?.find(({ row }) => row.message_id === message.id)?.row.operation_id
  )
  const { body, whole } = structuredMailCardBody({
    ...render,
    members: current.map((message, index) => ({
      message,
      followUp: ctx.replyFollowUp(db, message, sessionId),
      reportItem: reportItems[index],
      itemOwner: ctx.deps.itemOwner?.(message) ?? null,
      offered: offered[index]!
    }))
  })
  if (!body) {
    if (!again) {
      return 'split'
    }
    // An earlier card that no longer fits one: each of its messages again, under its own new id.
    let step: StructuredMailAdmitStep = 'next'
    const order = new Map(members.map((message, at) => [message.id, at]))
    for (const one of again.toSorted(
      (a, b) => (order.get(a.row.message_id) ?? 0) - (order.get(b.row.message_id) ?? 0)
    )) {
      step = await admitStructuredMailCard(
        ctx,
        db,
        mailboxHandle,
        target,
        [{ ...one, renew: true }],
        senderSnapshot,
        delegatedFromSessionId,
        onAdmitted
      )
      if (step === 'park') {
        return step
      }
    }
    return step
  }
  const renew = !again || again.some((one) => one.renew)
  const operationId = renew
    ? structuredMailCardIdOf(mintAgentSessionOperationId(Date.now()))
    : again[0]!.row.operation_id
  const mintedAt = renew ? Date.now() : again[0]!.row.minted_at_ms
  // Reserved before the send, with its delivered stamp, so a crash after it lands finds the card
  // instead of sending twice. Only the pass whose reservation lands sends. Until the chat has the card,
  // each later message holds its own id: a build that resends each message alone sends each once.
  let attempts: StructuredMailSendRow[] = []
  for (const [index, message] of members.entries()) {
    const attempt: StructuredMailSendRow = {
      mailbox_handle: mailboxHandle,
      message_id: message.id,
      session_id: sessionId,
      operation_id: index === 0 ? operationId : structuredMailCardMemberId(operationId, index),
      minted_at_ms: mintedAt,
      delegated_from_session_id: delegatedFromSessionId ?? null
    }
    const previous = again?.find(({ row }) => row.message_id === message.id)?.row.operation_id
    if (db.reserveStructuredMailSend(attempt, previous, whole)) {
      attempts.push(attempt)
    }
  }
  if (attempts.length !== members.length) {
    // Another pass holds part of it: give back what this one took; the next pass decides again.
    attempts.forEach((attempt) => db.releaseStructuredMailSend(attempt))
    return 'next'
  }
  const ids = members.map((message) => message.id)
  // The host's last answer, set inside its own check: a holder, so the read after the send sees it.
  const last: { owed: QueuedMessageOwed } = { owed: 'owed' }
  const outcome = await ctx.deps.host.send({
    sessionId,
    dispatchId: target.dispatchId,
    operationId,
    expectedRuntimeFence: fence,
    body,
    stillOwed: () => {
      // Every message of the card, one by one: a check that took one makes the card obsolete.
      const owed = ids.map((id) => ctx.authority.owedTo(sessionId, mailboxHandle, [id]))
      last.owed = owed.includes('stale')
        ? 'stale'
        : owed.includes('unavailable')
          ? 'unavailable'
          : 'owed'
      return (
        last.owed === 'owed' &&
        !shouldReleaseOrchestrationPointer(
          ctx.deps.getDb(),
          mailboxHandle,
          members,
          ctx.deps.getMessageWaiters(mailboxHandle)
        )
      )
    },
    // At once, not after the agent starts: a build that settles each message alone then finds the card.
    admitted: () => {
      attempts = db.moveStructuredMailSends(attempts, operationId)
    }
  })
  switch (outcome.kind) {
    case 'unattached':
    case 'refused':
      // Refused before admission (a full queue, a detached chat): retry on the session's next edge.
      attempts.forEach((attempt) => db.releaseStructuredMailSend(attempt))
      return 'park'
    case 'obsolete':
      attempts.forEach((attempt) => db.releaseStructuredMailSend(attempt))
      // A waiter or check took part of a folded card: the rest goes again on a fresh pass.
      if (last.owed === 'stale' || members.length > 1) {
        // Custody moved during the send: its owner now, a terminal included, is told.
        queueMicrotask(() => ctx.redeliver(mailboxHandle))
      }
      return last.owed === 'unavailable' ? 'park' : 'next'
    case 'queued':
      db.moveStructuredMailSends(attempts, operationId)
      onAdmitted?.(operationId, current)
      return 'next'
    case 'sent':
      attempts = db.moveStructuredMailSends(attempts, operationId)
      onAdmitted?.(operationId, current)
      // In doubt, including a resend the host answered from an earlier admission: never again.
      if (outcome.state === 'accepted' || outcome.state === 'unknown') {
        // One observation of the card answers for every message on it.
        const observed = await mailCustody.observeStructuredMailAttempt(ctx.deps.host, attempts[0]!)
        for (const attempt of attempts) {
          // A send's own answer in doubt points at the mail, as a settling pass would.
          const settled = mailCustody.settleStructuredMailAttempt(
            db,
            attempt,
            observed,
            () => ctx.authority.owedTo(sessionId, mailboxHandle, [attempt.message_id]),
            (row) => ctx.authority.repointOnce(row)
          )
          if (settled.released) {
            queueMicrotask(() => ctx.redeliver(mailboxHandle))
          }
        }
      }
      // Pending or rejected: the record decides on a later pass.
      return 'next'
  }
}

/** Item mail and mail with images go as their own card, as the chat shows them. */
function solo(message: MessageRow): boolean {
  return message.from_handle === BOT_ITEM_MAIL_SENDER || botItemMailImageBlocks(message).length > 0
}

/** A pass's selected mail, oldest first. Each card goes as soon as its first message is ready, as
 *  one card per message did; into a chat that card would start a turn in, it carries the following
 *  messages that are ready too. A working or held chat gets one card per message, as before: a
 *  working chat takes each in at its next step, and a held chat's cards keep their queue places. */
export async function admitStructuredMailBatch<TWaiter extends OrchestrationMessageWaiter>(
  base: StructuredMailCardAdmission<TWaiter>,
  db: OrchestrationDb,
  mailboxHandle: string,
  target: StructuredPointerTarget,
  batch: readonly MessageRow[],
  senderSnapshot: SenderSnapshotResolver,
  /** Whether a send would start a turn now; asked before the first card waits or folds. */
  idle: () => Promise<boolean>,
  /** Whether the chat still owns the mailbox: a takeover leaves the rest to the next pass. */
  owned: () => boolean
): Promise<StructuredMailAdmitStep> {
  const { ctx, ready, settled, stop } = startItemReads(base, db, batch)
  const admit = (members: MessageRow[]) =>
    admitStructuredMailCard(ctx, db, mailboxHandle, target, members, senderSnapshot)
  try {
    // One turn of the event loop: reads with nothing to fetch finish; a slow item store does not hold.
    await new Promise<void>((resolve) => setImmediate(resolve))
    // Only the first card can start a turn: the cards after it go one per message.
    let first = true
    for (let at = 0; at < batch.length;) {
      const head = batch[at]!
      if (!owned()) {
        return 'next'
      }
      // The first message's own guidance, as its own card would wait for it.
      await ctx.deps.reportItem?.(db, head)
      // Item-scoped work turns route eligible messages to a dedicated item session; any failure
      // or refusal before admission falls back immediately to the mailbox's default target.
      if (ctx.deps.routeTarget) {
        const routed = await ctx.deps
          .routeTarget({ db, mailboxHandle, defaultTarget: target, message: head })
          .catch(() => null)
        if (routed && routed.routed && routed.target.sessionId !== target.sessionId) {
          ctx.parkAdditional?.(mailboxHandle, routed.target.sessionId)
          first = false
          at += 1
          let step = await admitStructuredMailCard(
            ctx,
            db,
            mailboxHandle,
            routed.target,
            [head],
            senderSnapshot,
            target.sessionId,
            routed.onAdmitted
          )
          if (step === 'park') {
            routed.onFailed?.()
            step = await admit([head])
          }
          if (step === 'park') {
            return step
          }
          continue
        }
      }
      // Only into a chat this card would start a turn in; a working chat never waits to fold.
      let fold = first && !solo(head) && at + 1 < batch.length && (await idle().catch(() => false))
      if (fold && isFyi(head)) {
        // Behind an FYI, wait for the guidance of what may fold: up to the first message that needs
        // action, and never past one that goes as its own card.
        const solos = batch.findIndex(
          (message, index) =>
            index > at && (solo(message) || (ctx.deps.mayRouteTarget?.(db, message) ?? false))
        )
        const action = batch.findIndex((message, index) => index > at && !isFyi(message))
        const through = Math.min(
          solos === -1 ? batch.length : solos,
          action === -1 ? batch.length : action + 1
        )
        await settled(batch.slice(at + 1, through))
        fold = await idle().catch(() => false)
      }
      let end = at + 1
      // Mail already offered whole is only pointed at: it folds with its own kind.
      const offered = (message: MessageRow) => message.whole_offer_operation_id != null
      while (
        fold &&
        end < batch.length &&
        !solo(batch[end]!) &&
        !(ctx.deps.mayRouteTarget?.(db, batch[end]!) ?? false) &&
        offered(batch[end]!) === offered(head) &&
        ready(batch[end]!.id)
      ) {
        end++
      }
      const card = batch.slice(at, end)
      first = false
      at += card.length
      let step = await admit(card)
      for (const message of step === 'split' ? card : []) {
        step = await admit([message])
        if (step === 'park') {
          break
        }
      }
      if (step === 'park') {
        return step
      }
    }
  } finally {
    stop()
  }
  return 'next'
}

/** Earlier cards made again, each as one card, oldest first by their messages' sequence. */
export async function resendStructuredMailCards<TWaiter extends OrchestrationMessageWaiter>(
  base: StructuredMailCardAdmission<TWaiter>,
  db: OrchestrationDb,
  mailboxHandle: string,
  target: StructuredPointerTarget,
  resend: readonly mailCustody.StructuredMailResend[],
  senderSnapshot: SenderSnapshotResolver
): Promise<StructuredMailAdmitStep> {
  const ctx = withItemReads(base)
  const mine = resend.filter(
    (again) =>
      again.row.session_id === target.sessionId ||
      again.row.delegated_from_session_id === target.sessionId
  )
  // Only the sequences, to order the cards; each card reads its own messages when it is made.
  const sequences = new Map<string, number>()
  for (let at = 0; at < mine.length; at += 256) {
    const ids = mine.slice(at, at + 256).map(({ row }) => row.message_id)
    for (const row of db.db
      .prepare(`SELECT id, sequence FROM messages WHERE id IN (${ids.map(() => '?').join(',')})`)
      .all(...ids)) {
      sequences.set(String(row.id), Number(row.sequence))
    }
  }
  const cards = new Map<
    string,
    { first: number; sessionId: string; delegatedFrom: string | null; rows: mailCustody.StructuredMailResend[] }
  >()
  for (const again of mine) {
    const sequence = sequences.get(again.row.message_id) ?? Number.MAX_SAFE_INTEGER
    const key = `${again.row.session_id}\0${again.row.operation_id}`
    const card = cards.get(key) ?? {
      first: sequence,
      sessionId: again.row.session_id,
      delegatedFrom: again.row.delegated_from_session_id ?? null,
      rows: []
    }
    card.first = Math.min(card.first, sequence)
    card.rows.push(again)
    cards.set(key, card)
  }
  for (const card of [...cards.values()].toSorted((a, b) => a.first - b.first)) {
    const delegated = card.sessionId !== target.sessionId
    const cardTarget = delegated
      ? { sessionId: card.sessionId, dispatchId: target.dispatchId }
      : target
    const step = await admitStructuredMailCard(
      ctx,
      db,
      mailboxHandle,
      cardTarget,
      card.rows,
      senderSnapshot,
      card.delegatedFrom
    )
    if (step === 'park') {
      if (delegated) {
        // Delegated session is gone or refused: release its rows so the pass routes them fresh or falls back.
        for (const again of card.rows) {
          db.releaseStructuredMailSend(again.row)
        }
        continue
      }
      return 'park'
    }
  }
  return 'next'
}
