/** Hand a chat one card for a pass's mail: one operation id, a reservation per message. */

import type { MessageRow } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { SenderSnapshotResolver } from '../senders/agent-message-sender'
import {
  shouldReleaseOrchestrationPointer,
  type OrchestrationMessageWaiter
} from '../terminal-pointer/mailbox-pointer-eligibility'
import { mintAgentSessionOperationId } from './structured-pointer-operation-id'
import type {
  StructuredMailFollowUp,
  StructuredPointerDeliveryDependencies
} from './structured-mailbox-pointer-host-contract'
import { structuredMailMessage } from '../structured-mail/structured-mail-source'
import { structuredMailBatchMessage } from '../structured-mail/structured-mail-batch'
import type { StructuredMailSendRow } from '../../db/messages/structured-mail-send-store'
import type { QueuedMessageOwed } from '../../../../native-chat/agent-session-journal/queued-messages/queued-message-consume-error'
import type { AgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import * as mailCustody from '../structured-mail/structured-mail-custody'
import { BOT_ITEM_MAIL_SENDER } from '../../../../../shared/bots/bot-item-mail-sender'
import { botItemMailImageBlocks } from '../structured-mail/bot-item-mail-images'
import type { StructuredPointerTarget } from './structured-mailbox-pointer-delivery'
import type { BotItemReportFact } from '../../../../../shared/bots/bot-item-report-hint'

export type StructuredMailAdmitStep = 'next' | 'park' | 'split'

const REPORT_ITEM_READS_AT_ONCE = 8
/** One read's own timeout: a card never waits longer for guidance than one message's card did. */
const REPORT_ITEM_BUDGET_MS = 2_000

/** Each member's report item, a few reads at a time, within one budget for the whole card: guidance
 *  not read by then is left off, as for an item read that fails. */
async function readReportItems<TWaiter extends OrchestrationMessageWaiter>(
  ctx: StructuredMailCardAdmission<TWaiter>,
  db: OrchestrationDb,
  members: readonly MessageRow[]
): Promise<(BotItemReportFact | null)[]> {
  const read = ctx.deps.reportItem
  const items: (BotItemReportFact | null)[] = members.map(() => null)
  if (!read) {
    return items
  }
  let next = 0
  let open = true
  const worker = async () => {
    while (open && next < members.length) {
      const at = next++
      items[at] = await read(db, members[at]!).catch(() => null)
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    Promise.all(
      Array.from({ length: Math.min(REPORT_ITEM_READS_AT_ONCE, members.length) }, worker)
    ),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, REPORT_ITEM_BUDGET_MS)
      timer.unref?.()
    })
  ])
  clearTimeout(timer)
  open = false
  return [...items]
}

/** The same admission with each message's report item read once, however its batch splits. */
function withItemReads<TWaiter extends OrchestrationMessageWaiter>(
  ctx: StructuredMailCardAdmission<TWaiter>
): StructuredMailCardAdmission<TWaiter> {
  const read = ctx.deps.reportItem
  if (!read) {
    return ctx
  }
  const items = new Map<string, Promise<BotItemReportFact | null>>()
  const reportItem = (db: OrchestrationDb, message: MessageRow) => {
    let item = items.get(message.id)
    if (!item) {
      item = read(db, message).catch(() => null)
      items.set(message.id, item)
    }
    return item
  }
  return { ...ctx, deps: { ...ctx.deps, reportItem } }
}

export type StructuredMailCardAdmission<TWaiter extends OrchestrationMessageWaiter> = {
  deps: StructuredPointerDeliveryDependencies<TWaiter>
  authority: mailCustody.StructuredMailAuthority
  replyFollowUp: StructuredMailFollowUp
  redeliver: (mailboxHandle: string) => void
}

function isResend(
  input: readonly MessageRow[] | readonly mailCustody.StructuredMailResend[]
): input is readonly mailCustody.StructuredMailResend[] {
  return input.length > 0 && 'row' in input[0]!
}

/** One card for these messages, each with its own reservation under the card's one operation id.
 *  `again`: rows of an earlier card, made again. 'split' when they don't fit one card.
 *  A session whose agent is not running needs nothing first: an accepted send starts it. */
export async function admitStructuredMailCard<TWaiter extends OrchestrationMessageWaiter>(
  ctx: StructuredMailCardAdmission<TWaiter>,
  db: OrchestrationDb,
  mailboxHandle: string,
  target: StructuredPointerTarget,
  input: readonly MessageRow[] | readonly mailCustody.StructuredMailResend[],
  senderSnapshot: SenderSnapshotResolver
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
  const body =
    members.length === 1
      ? structuredMailMessage({
          ...render,
          message: members[0]!,
          followUp: ctx.replyFollowUp(db, members[0]!, sessionId),
          reportItem: reportItems[0]
        }).body
      : structuredMailBatchMessage({
          ...render,
          members: members.map((message, index) => ({
            message,
            followUp: ctx.replyFollowUp(db, message, sessionId),
            reportItem: reportItems[index]
          }))
        })
  if (!body) {
    if (!again) {
      return 'split'
    }
    // An earlier card that no longer fits one: each of its messages again, under its own new id.
    let step: StructuredMailAdmitStep = 'next'
    for (const one of again) {
      step = await admitStructuredMailCard(
        ctx,
        db,
        mailboxHandle,
        target,
        [{ ...one, renew: true }],
        senderSnapshot
      )
      if (step === 'park') {
        return step
      }
    }
    return step
  }
  const renew = !again || again.some((one) => one.renew)
  const operationId = renew ? mintAgentSessionOperationId(Date.now()) : again[0]!.row.operation_id
  const mintedAt = renew ? Date.now() : again[0]!.row.minted_at_ms
  // Reserved before the send, with its delivered stamp, so a crash after it lands finds the card
  // instead of sending twice. Only the pass whose reservation lands sends.
  const attempts: StructuredMailSendRow[] = []
  for (const message of members) {
    const attempt: StructuredMailSendRow = {
      mailbox_handle: mailboxHandle,
      message_id: message.id,
      session_id: sessionId,
      operation_id: operationId,
      minted_at_ms: mintedAt
    }
    const previous = again?.find(({ row }) => row.message_id === message.id)?.row.operation_id
    if (db.reserveStructuredMailSend(attempt, previous)) {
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
      if (last.owed === 'stale') {
        // Custody moved during the send: its owner now, a terminal included, is told.
        queueMicrotask(() => ctx.redeliver(mailboxHandle))
      }
      return last.owed === 'unavailable' ? 'park' : 'next'
    case 'queued':
      return 'next'
    case 'sent':
      // In doubt, including a resend the host answered from an earlier admission: never again.
      if (outcome.state === 'accepted' || outcome.state === 'unknown') {
        // One observation of the card answers for every message on it.
        const observed = await mailCustody.observeStructuredMailAttempt(ctx.deps.host, attempts[0]!)
        for (const attempt of attempts) {
          const settled = mailCustody.settleStructuredMailAttempt(db, attempt, observed, () =>
            ctx.authority.owedTo(sessionId, mailboxHandle, [attempt.message_id])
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

/** A pass's selected mail, oldest first. To a chat that would start a turn with it (`fold`), as few
 *  cards as it can be: runs between solo messages fold. A working or held chat gets one card per
 *  message, as before: a working chat takes each in at its next step, and a card that waits in a
 *  held chat's queue keeps its own place there. */
export async function admitStructuredMailBatch<TWaiter extends OrchestrationMessageWaiter>(
  base: StructuredMailCardAdmission<TWaiter>,
  db: OrchestrationDb,
  mailboxHandle: string,
  target: StructuredPointerTarget,
  batch: readonly MessageRow[],
  senderSnapshot: SenderSnapshotResolver,
  fold: boolean
): Promise<StructuredMailAdmitStep> {
  const ctx = withItemReads(base)
  const cards: MessageRow[][] = []
  for (const message of batch) {
    const last = cards.at(-1)
    if (fold && last && !solo(message) && !solo(last[0]!)) {
      last.push(message)
    } else {
      cards.push([message])
    }
  }
  for (const card of cards) {
    const admit = (members: MessageRow[]) =>
      admitStructuredMailCard(ctx, db, mailboxHandle, target, members, senderSnapshot)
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
  const cards = new Map<string, { first: number; rows: mailCustody.StructuredMailResend[] }>()
  for (const again of resend) {
    if (again.row.session_id !== target.sessionId) {
      continue
    }
    const sequence = db.getMessageById(again.row.message_id)?.sequence ?? Number.MAX_SAFE_INTEGER
    const card = cards.get(again.row.operation_id) ?? { first: sequence, rows: [] }
    card.first = Math.min(card.first, sequence)
    card.rows.push(again)
    cards.set(again.row.operation_id, card)
  }
  for (const card of [...cards.values()].toSorted((a, b) => a.first - b.first)) {
    if (
      (await admitStructuredMailCard(ctx, db, mailboxHandle, target, card.rows, senderSnapshot)) ===
      'park'
    ) {
      return 'park'
    }
  }
  return 'next'
}
