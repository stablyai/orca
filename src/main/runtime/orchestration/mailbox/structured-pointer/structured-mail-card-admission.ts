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
  StructuredMailCardOptions,
  StructuredMailFollowUp,
  StructuredPointerDeliveryDependencies
} from './structured-mailbox-pointer-host-contract'
import { structuredMailCardBody } from '../structured-mail/structured-mail-batch'
import {
  takeSplitSource,
  type StructuredMailAdmissionCache
} from './structured-mail-admission-cache'
import type { StructuredMailSendRow } from '../../db/messages/structured-mail-send-store'
import type { QueuedMessageOwed } from '../../../../native-chat/agent-session-journal/queued-messages/queued-message-consume-error'
import type { AgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import * as mailCustody from '../structured-mail/structured-mail-custody'
import type { StructuredPointerTarget } from './structured-mailbox-pointer-delivery'
import { readReportItems } from './structured-mail-report-items'
import type { StructuredMailRetryHooks } from '../structured-mail/structured-mail-start-retry'
import { restoredMailNeedsRunningAgent } from './restored-mail-admission'
import * as coalesce from '../structured-mail/structured-mail-coalesce'

export type StructuredMailAdmitStep = 'next' | 'park' | 'split'

export type StructuredMailCardAdmission<TWaiter extends OrchestrationMessageWaiter> = {
  deps: StructuredPointerDeliveryDependencies<TWaiter>
  authority: mailCustody.StructuredMailAuthority
  replyFollowUp: StructuredMailFollowUp
  redeliver: (mailboxHandle: string) => void
  /** Settle the mailbox again on a fresh pass before any more of its mail is sent; this pass parks. */
  recheck?: (mailboxHandle: string) => 'park'
  startRetry?: StructuredMailRetryHooks
  /** The chat's queue took this card to wait its turn. */
  onQueued?: (
    mailboxHandle: string,
    sessionId: string,
    operationId: string,
    card: readonly MessageRow[]
  ) => void
}

function isResend(
  input: readonly MessageRow[] | readonly mailCustody.StructuredMailResend[]
): input is readonly mailCustody.StructuredMailResend[] {
  return input.length > 0 && 'row' in input[0]!
}

/** One card for these messages, each with its own reservation, under the card's one operation id once
 *  the chat has it.
 *  `again`: rows of an earlier card, made again. 'split' when they don't fit one card, unless
 *  `fitPrefix` lets the card carry only the oldest messages that fit: `cache.fitted` says how many.
 *  `attempted` hears the messages the card carries, before they are reserved.
 *  A session whose agent is not running needs nothing first: an accepted send starts it. */
export async function admitStructuredMailCard<TWaiter extends OrchestrationMessageWaiter>(
  ctx: StructuredMailCardAdmission<TWaiter>,
  db: OrchestrationDb,
  mailboxHandle: string,
  target: StructuredPointerTarget,
  input: readonly MessageRow[] | readonly mailCustody.StructuredMailResend[],
  senderSnapshot: SenderSnapshotResolver,
  admissionCache?: StructuredMailAdmissionCache,
  options?: StructuredMailCardOptions
): Promise<StructuredMailAdmitStep> {
  const sessionId = target.sessionId
  const again = isResend(input) ? input : null
  const members = (
    isResend(input)
      ? input.flatMap(({ row }) => db.getMessageById(row.message_id) ?? [])
      : [...input]
  ).toSorted((a, b) => a.sequence - b.sequence)
  // Before any send: a refusal would only retry, or keep re-offering escalations, for nothing.
  if (members.length === 0 || ctx.deps.host.chatGone?.(sessionId)) {
    return members.length === 0 ? 'next' : 'park'
  }
  const canRetryStart = () =>
    !ctx.deps.host.mailHeld?.(sessionId, mailboxHandle) &&
    !restoredMailNeedsRunningAgent(mailboxHandle)
  const retryRefusal = () =>
    !again && !restoredMailNeedsRunningAgent(mailboxHandle)
      ? ctx.deps.escalationAdmission
      : undefined
  // Read before the fence, so a slow item read cannot leave the send a stale one; it never stops the send.
  const reportItems = await readReportItems(ctx, db, members)
  const fence = ctx.deps.host.currentFence(sessionId)
  if (fence === null) {
    const retry = retryRefusal()
    if (retry) {
      for (const { id, type } of members) {
        if (type === 'escalation') {
          retry(id, mailboxHandle, false)
        }
      }
    }
    if (canRetryStart()) {
      ctx.startRetry?.scheduleRefused(mailboxHandle, sessionId)
    }
    return 'park'
  }
  const cache: StructuredMailAdmissionCache = admissionCache ?? { provenance: new Map() }
  const precomputedFrom =
    members.length === 1
      ? takeSplitSource(cache, sessionId, mailboxHandle, target.dispatchId, fence, members[0]!.id)
      : undefined
  const render = {
    db,
    mailboxHandle,
    ...target,
    cliCommand: ctx.deps.getCliCommand(),
    senderSnapshot,
    provenanceCache: cache.provenance,
    ...(precomputedFrom ? { precomputedFrom } : {}),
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
  const prepared = current.map((message, index) => ({
    message,
    followUp: ctx.replyFollowUp(db, message, sessionId),
    reportItem: reportItems[index],
    itemOwner: ctx.deps.itemOwner?.(message) ?? null,
    offered: offered[index]!
  }))
  let take = prepared.length
  let built = structuredMailCardBody({ ...render, members: prepared })
  // Too large for one card: the oldest half, until it fits. One message always fits, as a pointer.
  while (!built.body && built.splitReason === 'size' && options?.fitPrefix && !again) {
    take = Math.ceil(take / 2)
    built = structuredMailCardBody({ ...render, members: prepared.slice(0, take) })
  }
  const { body, whole, splitSources } = built
  if (!body) {
    if (splitSources) {
      cache.split = {
        sessionId,
        mailboxHandle,
        dispatchId: target.dispatchId,
        fence,
        sources: splitSources
      }
    }
    if (!again) {
      return 'split'
    }
    // An earlier card that no longer fits one: each of its messages again, under its own new id.
    let step: StructuredMailAdmitStep = 'next'
    const order = new Map(members.map((message, at) => [message.id, at]))
    try {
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
          cache
        )
        // A probe's card that no longer fits sends only its first piece this wave.
        if (step === 'park' || one.probe) {
          return step
        }
      }
    } finally {
      cache.split = undefined
    }
    return step
  }
  cache.fitted = take
  const card = members.slice(0, take)
  card.forEach((message) => options?.attempted?.(message))
  const renew = !again || again.some((one) => one.renew)
  const operationId = renew
    ? structuredMailCardIdOf(mintAgentSessionOperationId(Date.now()))
    : again[0]!.row.operation_id
  const mintedAt = renew ? Date.now() : again[0]!.row.minted_at_ms
  // Reserved before the send, with its delivered stamp, so a crash after it lands finds the card
  // instead of sending twice. Only the pass whose reservation lands sends. Until the chat has the card,
  // each later message holds its own id: a build that resends each message alone sends each once.
  let attempts: StructuredMailSendRow[] = []
  let escalationIds: Set<string> | undefined
  for (const [index, message] of card.entries()) {
    const attempt: StructuredMailSendRow = {
      mailbox_handle: mailboxHandle,
      message_id: message.id,
      session_id: sessionId,
      operation_id: index === 0 ? operationId : structuredMailCardMemberId(operationId, index),
      minted_at_ms: mintedAt
    }
    const previous = again?.find(({ row }) => row.message_id === message.id)?.row.operation_id
    const isEscalation = message.type === 'escalation'
    if (db.reserveStructuredMailSend(attempt, previous, whole, !isEscalation)) {
      attempts.push(attempt)
      if (isEscalation) {
        escalationIds ??= new Set()
        escalationIds.add(message.id)
      }
    }
  }
  if (attempts.length !== card.length) {
    // Another pass holds part of it: give back what this one took; the next pass decides again.
    attempts.forEach((attempt) => db.releaseStructuredMailSend(attempt))
    return 'next'
  }
  const ids = card.map((message) => message.id)
  // The host's last answer, set inside its own check: a holder, so the read after the send sees it.
  const last: { owed: QueuedMessageOwed; wakeGone: boolean } = { owed: 'owed', wakeGone: false }
  let admitted = false
  const markAdmitted = () => {
    if (admitted) {
      return
    }
    admitted = true
    ctx.startRetry?.clearDeadline(mailboxHandle)
    attempts = db.moveStructuredMailSends(attempts, operationId)
    if (escalationIds) {
      db.markAsDelivered([...escalationIds], mailboxHandle)
      escalationIds.forEach((id) => ctx.deps.escalationAdmission?.(id, mailboxHandle, true))
    }
  }
  const externalWake =
    !again && !options?.passiveOnly && coalesce.isPassiveBatch(mailboxHandle, card)
  const outcome = await ctx.deps.host.send({
    ...target,
    operationId,
    expectedRuntimeFence: fence,
    mailboxHandle,
    passiveOnly: options?.passiveOnly,
    ...(externalWake ? { externalWake: true } : {}),
    body,
    stillOwed: () => {
      const [liveDb, w] = [ctx.deps.getDb(), ctx.deps.getMessageWaiters(mailboxHandle)]
      // Every message of the card, one by one: a check that took one makes the card obsolete.
      const owed = ids.map((id) => ctx.authority.owedTo(sessionId, mailboxHandle, [id]))
      const rel = shouldReleaseOrchestrationPointer(liveDb, mailboxHandle, card, w)
      const r = options?.reservedTypes
      const ext = externalWake ? { db: liveDb, m: mailboxHandle, w, r } : null
      const res = coalesce.cardStillOwed(owed, rel, ext)
      ;[last.owed, last.wakeGone] = [res.owed, res.wakeGone]
      return res.ok
    },
    // At once, not after the agent starts: a build that settles each message alone then finds the card.
    admitted: markAdmitted
  })
  switch (outcome.kind) {
    case 'unattached':
    case 'refused': {
      // A final refusal arms no escalation retry either: the mailbox's next edge decides.
      const retry = 'final' in outcome ? undefined : retryRefusal()
      for (const attempt of attempts) {
        if (!retry || !escalationIds?.has(attempt.message_id)) {
          continue
        }
        const release = () => db.releaseStructuredMailSend(attempt)
        let cleanup: (() => void) | undefined
        try {
          release()
        } catch {
          cleanup = release
        }
        retry(attempt.message_id, mailboxHandle, false, cleanup ? { release: cleanup } : undefined)
      }
      for (const attempt of attempts) {
        if (!retry || !escalationIds?.has(attempt.message_id)) {
          db.releaseStructuredMailSend(attempt)
        }
      }
      if (canRetryStart()) {
        ctx.startRetry?.scheduleRefused(mailboxHandle, sessionId, 'final' in outcome)
      }
      return 'park'
    }
    case 'obsolete':
      attempts.forEach((attempt) => db.releaseStructuredMailSend(attempt))
      // A waiter or check took part of a folded card: the rest goes again on a fresh pass.
      if (last.wakeGone || last.owed === 'stale' || card.length > 1) {
        // Custody moved during the send: its owner now, a terminal included, is told.
        queueMicrotask(() => ctx.redeliver(mailboxHandle))
      }
      return last.wakeGone || last.owed === 'unavailable' ? 'park' : 'next'
    case 'queued':
      markAdmitted()
      cache.queued = true
      ctx.onQueued?.(mailboxHandle, sessionId, operationId, card)
      return 'next'
    case 'sent':
      markAdmitted()
      // In doubt, including a resend the host answered from an earlier admission: never again.
      if (outcome.state === 'accepted' || outcome.state === 'unknown') {
        // One observation of the card answers for every message on it.
        const observed = await mailCustody.observeStructuredMailAttempt(ctx.deps.host, attempts[0]!)
        if (observed.state.kind === 'accepted') {
          ctx.startRetry?.forget(mailboxHandle)
        }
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
      // Rejected at once: a fresh pass reads what that means before more mail goes. Pending: the
      // record decides on a later pass.
      return outcome.state === 'rejected' ? (ctx.recheck?.(mailboxHandle) ?? 'park') : 'next'
  }
}
