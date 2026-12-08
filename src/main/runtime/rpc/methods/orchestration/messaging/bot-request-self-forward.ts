// Self-chat request forwarding: planning which open request(s) a self-forward carries, building
// the forwarded payload/receipt, and following forwards during settlement, drops, and start failures.
import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import {
  findUnreadForwardInMailboxes,
  forwardedOriginalsOf,
  hasOpenForwardForOriginal,
  isBotRequestForward,
  recordBotRequestForwards
} from '../../../../orchestration/db/bot-requests/bot-request-forwards'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import {
  botRequestPayload,
  botRequestSenderName,
  botRequestView,
  type BotRequestRecord
} from '../../../../../bots/bot-request-view'
import { BOT_REQUEST_UNREAD_NOTE } from '../../../../../bots/bot-request-pending-view'
import { heldChatSentNext, type HeldChat } from '../../../../../bots/bot-held-chat-request'
import {
  callerMailboxHandles,
  linkWorkerToQuestion,
  type WorkerQuestionLink
} from '../worker/start/worker-question-link'
import { toOtherChat } from './bot-recipient'
import { botRequestRecord } from './bot-request-record'
import type { SendBotRequestArgs } from './bot-request-send-args'
import { exposeMessage } from './mailbox-message-receipt'

export type ForwardedRequestTarget = {
  record: BotRequestRecord
  messageId: string
  from: string
}

export type SelfForwardPlan = {
  carried: string[]
  targets: ForwardedRequestTarget[]
  forLinks?: WorkerQuestionLink[]
  ambiguousOpen?: { id: string; asker: string }[]
}

export function planSelfForward(
  args: SendBotRequestArgs,
  targetBotId: string,
  purpose: BotRequestRecord['purpose'],
  inGroup: boolean
): SelfForwardPlan {
  const { db, acting, receiving, params, sender } = args
  const explicit =
    params.forQuestion === undefined
      ? []
      : [...new Set(Array.isArray(params.forQuestion) ? params.forQuestion : [params.forQuestion])]
  const isSelfForward =
    !acting.worker &&
    !inGroup &&
    acting.bot !== null &&
    acting.bot.id === targetBotId &&
    toOtherChat(receiving, acting.sessionId)
  if (explicit.length > 0 && (!isSelfForward || purpose === 'status')) {
    throw new OrchestrationError(
      'invalid_argument',
      !isSelfForward
        ? '--for on a bot send is only for forwarding to another chat of your own.'
        : '--for cannot be used with --type status.'
    )
  }
  if (!isSelfForward || purpose === 'status') {
    return { carried: [], targets: [] }
  }
  const mailboxes = callerMailboxHandles(db, sender)
  const validate = (id: string): string | null => {
    const message = db.getMessageById(id)
    const req = db.getBotRequest(id)
    if (!message || !req || req.purpose === 'status') {
      return `${id} is not a forwardable request this Orca holds`
    }
    if (db.getBotRequestOutcome(id) !== null) {
      return `${id} is already settled`
    }
    if (req.purpose === 'question') {
      const link = linkWorkerToQuestion(db, id, sender, false)
      return link.linked ? null : link.why
    }
    return req.to_bot_id === acting.bot?.id &&
      (acting.turn.requestIds.includes(id) ||
        mailboxes.has(message.to_handle) ||
        findUnreadForwardInMailboxes(db, id, mailboxes) !== null)
      ? null
      : `${id} was not sent to you`
  }
  const expand = (ids: readonly string[]): string[] => [
    ...new Set(
      ids.flatMap((id) => {
        const open = forwardedOriginalsOf(db, [id], { onlyOpen: true })
        return open.length > 0 ? open : [id]
      })
    )
  ]
  const toTargets = (ids: readonly string[]): ForwardedRequestTarget[] =>
    ids.flatMap((id) => {
      const origRecord = botRequestRecord(db, id)
      const origMsg = db.getMessageById(id)
      return origRecord && origMsg
        ? [{ record: origRecord, messageId: id, from: origMsg.from_handle }]
        : []
    })

  if (explicit.length > 0) {
    const carried: string[] = []
    const forLinks = expand(explicit).map((id): WorkerQuestionLink => {
      const why = validate(id)
      if (why === null) {
        carried.push(id)
        return { question: id, linked: true }
      }
      return { question: id, linked: false, why }
    })
    return { carried, targets: toTargets(carried), forLinks }
  }
  const open = expand(acting.turn.requestIds).filter((id) => validate(id) === null)
  if (open.length === 1) {
    return { carried: open, targets: toTargets(open) }
  }
  if (open.length < 2) {
    return { carried: [], targets: [] }
  }
  return {
    carried: [],
    targets: [],
    ambiguousOpen: open.map((id) => {
      const origRecord = botRequestRecord(db, id)
      const origMsg = db.getMessageById(id)
      return {
        id,
        asker:
          origRecord && origMsg
            ? botRequestSenderName(origRecord, origMsg.from_handle)
            : 'another agent'
      }
    })
  }
}

/** Mail payload for a bot request, pointing directly at carried original request id(s) on forwards. */
export function forwardedBotRequestPayload(
  record: BotRequestRecord,
  messageId: string,
  from: string,
  images: readonly string[] | undefined,
  targets: readonly ForwardedRequestTarget[]
): string {
  if (targets.length === 0) {
    return botRequestPayload(record, messageId, from, images)
  }
  if (targets.length === 1) {
    return botRequestPayload(targets[0].record, targets[0].messageId, targets[0].from, images)
  }
  const base = botRequestView(record, messageId, from)
  const view: Record<string, string> = {
    ...base,
    from: targets.map((entry) => botRequestSenderName(entry.record, entry.from)).join(', '),
    answer: targets
      .map(
        (entry) =>
          `${botRequestSenderName(entry.record, entry.from)} (${entry.messageId}): orca orchestration reply --id ${entry.messageId} --body '<your answer>'`
      )
      .join('; '),
    answerAppears: "each sender's conversation directly"
  }
  return JSON.stringify({
    botRequest: view,
    ...(images && images.length > 0 ? { images } : {})
  })
}

export function buildBotSendReceipt(
  message: MessageRow,
  record: BotRequestRecord,
  targetName: string,
  held: HeldChat | null | undefined,
  plan: SelfForwardPlan
): Record<string, unknown> {
  let next =
    plan.carried.length > 0 && !held
      ? `${targetName}'s other chat has it and will answer directly. ${BOT_REQUEST_UNREAD_NOTE}`
      : heldChatSentNext(record, held)
  const extra: Record<string, unknown> = {}
  if (plan.forLinks?.length === 1) {
    extra.forQuestion = plan.forLinks[0]
  } else if (plan.forLinks && plan.forLinks.length >= 2) {
    extra.forQuestions = plan.forLinks
    const unlinked = plan.forLinks.filter((link) => !link.linked)
    if (unlinked.length > 0) {
      next = `${next} Not forwarded: ${unlinked.map((link) => `${link.question} (${link.why})`).join('; ')}.`
    }
  }
  if (plan.ambiguousOpen && plan.ambiguousOpen.length >= 2) {
    const list = plan.ambiguousOpen.map((item) => `${item.id} (${item.asker})`).join(', ')
    const reminder = `You have ${plan.ambiguousOpen.length} open requests in this turn (${list}), so none was forwarded automatically. Pass --for <id> to forward the ones this chat should answer.`
    extra.openQuestion = reminder
    extra.openQuestions = plan.ambiguousOpen.map((item) => item.id)
    next = `${next} ${reminder}`
  }
  return { message: exposeMessage(message), next, ...extra }
}

/** Resolves start-failure pending notice targets, following forwards to their original senders. */
export function pendingNoticeTargets(
  db: OrchestrationDb,
  requestIds: readonly string[]
): { message: MessageRow; attemptMessageId: string }[] {
  return requestIds.flatMap((id) => {
    const ids = isBotRequestForward(db, id)
      ? forwardedOriginalsOf(db, [id], { onlyOpen: true })
      : [id]
    return ids.flatMap((origId) => {
      const message = db.getMessageById(origId)
      return message ? [{ message, attemptMessageId: id }] : []
    })
  })
}

/** Resolves open handoffs to settle on turn end, skipping forwarded originals and following forwards. */
export function settleableHandoffIds(db: OrchestrationDb, requestIds: readonly string[]): string[] {
  const openIds = new Set<string>()
  for (const id of requestIds) {
    if (db.getBotRequestOutcome(id) !== null) {
      continue
    }
    const isFwd = isBotRequestForward(db, id)
    const candidates = isFwd ? forwardedOriginalsOf(db, [id], { onlyOpen: true }) : [id]
    for (const origId of candidates) {
      if (
        db.getBotRequest(origId)?.purpose === 'handoff' &&
        !hasOpenForwardForOriginal(db, origId, isFwd ? id : undefined)
      ) {
        openIds.add(origId)
      }
    }
  }
  return [...openIds]
}

/** Ordering invariant: forward admission and release of the main chat's hold happen in one
 *  transaction (`admitBotRequest` / `admitReservedBotRequest` `onAdmitted`), with no await in between. */
export function withForwardAdmission(
  db: OrchestrationDb,
  messageId: string,
  plan: SelfForwardPlan,
  onAdmitted: (() => void) | undefined
): (() => void) | undefined {
  return plan.carried.length === 0
    ? onAdmitted
    : () => {
        recordBotRequestForwards(db, messageId, plan.carried)
        onAdmitted?.()
      }
}

/** Partitions unread bot requests into question/forward drops vs handoffs whose senders are told. */
export function partitionUnreadDrops(
  db: OrchestrationDb,
  unread: readonly { request: { purpose: string }; message: MessageRow }[]
): {
  directDrops: { messageId: string; questionLike: boolean; recordEmptyDrop: boolean }[]
  handoffs: { message: MessageRow; readIds: string[] }[]
} {
  const directDrops: { messageId: string; questionLike: boolean; recordEmptyDrop: boolean }[] = []
  const handoffs: { message: MessageRow; readIds: string[] }[] = []
  for (const { request, message } of unread) {
    if (isBotRequestForward(db, message.id)) {
      const originals = forwardedOriginalsOf(db, [message.id], { onlyOpen: true })
      const hasQuestion = originals.some((id) => db.getBotRequest(id)?.purpose === 'question')
      const fwdHandoffs = originals
        .filter((id) => db.getBotRequest(id)?.purpose === 'handoff')
        .flatMap((id) => db.getMessageById(id) ?? [])
      directDrops.push({
        messageId: message.id,
        questionLike: hasQuestion,
        recordEmptyDrop: !hasQuestion && fwdHandoffs.length === 0
      })
      handoffs.push(...fwdHandoffs.map((orig) => ({ message: orig, readIds: [] })))
    } else if (request.purpose === 'question') {
      directDrops.push({ messageId: message.id, questionLike: true, recordEmptyDrop: false })
    } else {
      handoffs.push({ message, readIds: [message.id] })
    }
  }
  return { directDrops, handoffs }
}
