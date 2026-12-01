/** Stores mail to a bot with Orca's record of the request beside it, after the checks pass. */

import { isBotGroupMemberSession } from '../../../../../../shared/bots/bot-group'
import { runtimeBotGroups } from '../../../../../bots/bot-group-runtime'
import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import { runtimeBotChats } from '../../../../../bots/bot-chat-session'
import {
  failureHeldChat,
  heldChatSentNext,
  type HeldChat
} from '../../../../../bots/bot-held-chat-request'
import { admitInNewChat, sessionAddress } from './bot-request-conversation'
import { ownerChatCard } from './bot-request-owner-card'
import { botRequestView, type BotRequestRecord } from '../../../../../bots/bot-request-view'
import { requestAskersOf } from '../../../../../bots/bot-request-askers-of'
import type { BotRequestAdmission } from '../../../../orchestration/db/bot-requests/bot-request-store'
import {
  BOT_REQUEST_TYPE_REFUSAL,
  botNotFound,
  botRequestRefusal,
  isBotRequestPurpose
} from '../../../../../bots/bot-request-policy'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { generateId } from '../../../../orchestration/db/generated-id'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { SendParams } from './send-params'
import {
  refuse,
  toOtherChat,
  type ActingMail,
  type ActingSender,
  type ReceivingBot
} from './bot-recipient'
import { exposeMessage } from './mailbox-message-receipt'
import { resolveItem } from '../../bots-items-write-support'
import { assertBotItemOwnerWrite } from '../../../../../bots/bot-items-tables'
import type { BotItemBotActor } from '../../../../../bots/bot-items-input'
import { recordReceiptForPostCommitNudge } from './mutation-replay-nudge'
import { botRequestChain, botRequestSendKey } from './bot-request-chain'
import { answersRequest, askedInConversation, botRequestSender } from './bot-request-record'
import type { PairedSender } from '../../../../../../shared/orchestration/mailbox/paired-sender-name'
import { resolveBareOrchestrationRecipient } from './recipient-routing'
import { handoffMailbox } from '../../../../orchestration/dock/worker-dock-delegations'
import { handoffInProgress, stageItemHandoff } from './bot-item-handoff-admission'

type SendParamsInput = Pick<
  z.infer<typeof SendParams>,
  'subject' | 'body' | 'type' | 'priority' | 'threadId' | 'item'
>

export type SendBotRequestArgs = ActingMail & {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  params: SendParamsInput
  from: string
  to: string
  receiving: ReceivingBot
  acting: ActingSender
  senderRunId: string | undefined
  senderPaneKey: string | undefined
  recordMutationReceipt: ((receipt: unknown) => void) | undefined
  messageId?: string
  /** Who sent it as the card shows them, for a sender this Orca has no record of (another computer's). */
  senderSnapshot?: string
  /** Its sender is an agent on a computer paired with this one, either side of the pairing. */
  pairedSender?: PairedSender
  /** Store images claimed for the receiving chat (`send --item --file`). */
  images?: readonly string[]
  /** Nudges the sender runs later instead of now. */
  held?: (() => void)[]
  /** Verified writer for a self-handoff that moves the item's owning chat. */
  itemOwner?: BotItemBotActor
  /** Commits with the request's admission, before anyone is woken for it. */
  onAdmitted?: () => void
}

/** Every refusal, from the first check to a blocked admission, leaves the owner's card. */
export async function sendBotRequest(args: SendBotRequestArgs): Promise<unknown> {
  const asked = askedInConversation(args.runtime, args.acting)
  const card = ownerChatCard(args.acting, args.receiving, args.params, asked)
  try {
    return await admitBotRequestMail(args, card, asked)
  } catch (error) {
    card.refused(error)
    throw error
  }
}

async function admitBotRequestMail(
  args: SendBotRequestArgs,
  card: ReturnType<typeof ownerChatCard>,
  asked: Pick<BotRequestRecord, 'askedInConversation'>
): Promise<unknown> {
  const { runtime, db, params, receiving, acting } = args
  const chain = botRequestChain(db, acting.sessionId, acting.turn)
  /** Checked now and again just before storing, after every wait, against the bot as it is then. */
  const check = () => {
    const bot = runtime.bots.list().find((entry) => entry.id === receiving.bot.id)
    const refusal = bot
      ? botRequestRefusal({
          enabled: runtime.bots.enabled(),
          target: bot,
          senderBotId: acting.bot?.id ?? null,
          toOtherChat: toOtherChat(receiving, acting.sessionId),
          type: params.type,
          fromWorker: acting.worker !== undefined
        })
      : botNotFound(receiving.bot.name, runtime.bots.list())
    if (refusal || !bot || !isBotRequestPurpose(params.type)) {
      return refuse(refusal ?? BOT_REQUEST_TYPE_REFUSAL)
    }
    return { bot, purpose: params.type }
  }
  const { bot: target, purpose } = check()
  const groupScope = isBotGroupMemberSession(acting.sessionId)
    ? await runtimeBotGroups(runtime).peerScope(acting.sessionId, target.id, acting.turn.rootItemId)
    : null
  if (groupScope && receiving.newChat) {
    throw new OrchestrationError(
      'invalid_argument',
      "A group's bots answer in the group's own chats, so send it again without --chat new."
    )
  }
  // Kept by uid: an item's number reads as a different item on a paired computer.
  const items = params.item ? runtime.botItems.store(!args.itemOwner) : null
  const item = items && params.item ? await resolveItem(items, params.item) : null
  const itemOwner = args.itemOwner
  const handoff = itemOwner && item && items ? { itemOwner, item, items } : null
  if (handoff) {
    assertBotItemOwnerWrite(handoff.item, handoff.itemOwner)
  }
  const record: BotRequestRecord = {
    ...(groupScope
      ? {
          group: {
            id: groupScope.group.id,
            rootRequestId: groupScope.rootRequestId,
            rootSequence: groupScope.rootSequence,
            sourceSessionId: groupScope.source.sessionId,
            targetSessionId: groupScope.target.sessionId
          }
        }
      : {}),
    ...(item ? { item: item.uid } : {}),
    ...(handoff ? { itemHandoff: handoff.item.number } : {}),
    ...botRequestSender(acting.bot, args.pairedSender),
    ...(acting.worker ? { fromWorker: true } : {}),
    toBotId: target.id,
    toBotName: target.name,
    purpose,
    depth: chain.depth,
    askers: requestAskersOf(acting.turn),
    askedBy: acting.turn.askedBy,
    request: groupScope?.originalHumanInstruction ?? acting.turn.request,
    conversation: acting.conversation,
    ...(acting.triggeredBy ? { triggeredBy: acting.triggeredBy } : {}),
    ...(acting.turn.origin ? { origin: acting.turn.origin } : {}),
    ...(acting.turn.originPlace ? { originPlace: acting.turn.originPlace } : {}),
    ...asked,
    ...answersRequest(db, acting)
  }
  // A worker's send is its own: another worker asking the same still gets an answer.
  const sendTurn = acting.worker ? `dispatch:${acting.worker}` : chain.turnKey
  const key = {
    rootKey: chain.rootKey ?? `send:${randomUUID()}`,
    // Only this same send again is a duplicate; a new request to a bot the chain reached is delivered.
    ...(sendTurn
      ? { sendKey: botRequestSendKey(sendTurn, target.id, purpose, params, handoff?.item.uid) }
      : {}),
    toBotId: target.id,
    purpose
  }
  const blockedReceipt = (
    blocked: Exclude<BotRequestAdmission, { kind: 'sent' }>
  ): { sent: false; receipt: unknown } => {
    const earlier = db.getMessageById(blocked.messageId)
    if (handoff && !earlier) {
      throw handoffInProgress()
    }
    return {
      sent: false,
      receipt: {
        ...(earlier ? { message: exposeMessage(earlier) } : {}),
        duplicate: true,
        next: `${target.name} already has this request, so no second message was sent.`
      }
    }
  }
  const messageId = args.messageId ?? generateId('msg')
  // Checked before a conversation is made for it; the store checks again as it stores.
  const blocked = db.botRequestBlocked(key)
  if (blocked) {
    return blockedReceipt(blocked).receipt
  }
  // The whole payload is Orca's, so the receiving bot never reads the sender's own fields as these.
  const payload = JSON.stringify({
    botRequest: botRequestView(record, messageId, args.from),
    ...(args.images?.length ? { images: args.images } : {})
  })
  const request = {
    ...key,
    fromBotId: record.fromBotId,
    depth: record.depth,
    record: JSON.stringify(record)
  }
  /** `reserved`: the request's place is already held, so only its mail is stored. */
  /** `held`: the chat a failed turn holds that this request queues in, named to the sender. */
  const prepareAdmission = (address: string) => {
    const recipient =
      address.startsWith('run:') && receiving.via === 'address'
        ? { ok: true as const, to: address, runId: address.slice('run:'.length) }
        : resolveBareOrchestrationRecipient({
            runtime,
            db,
            handle: address,
            senderRunId: args.senderRunId,
            senderCoordinates: (runId) => db.getCoordinatedRun(args.sender, runId) !== undefined
          })
    if (!recipient.ok) {
      throw new OrchestrationError(recipient.code, recipient.message)
    }
    // The bot may have been paused or removed while the Chat was found.
    check()
    runtimeBotGroups(runtime).assertPeerScope(groupScope)
    return {
      id: messageId,
      from: args.from,
      ...handoffMailbox(recipient, address),
      subject: params.subject,
      body: params.body,
      type: purpose,
      priority: params.priority,
      threadId: params.threadId,
      payload,
      orcaAuthored: 'bot-request' as const,
      senderPaneKey: args.senderPaneKey,
      answerSenderSnapshot: args.senderSnapshot
    }
  }
  const admit = (
    mail: ReturnType<typeof prepareAdmission>,
    reserved = false,
    held?: HeldChat | null
  ) => {
    const existing = reserved && transfer ? db.getMessageById(mail.id) : undefined
    const admission: BotRequestAdmission = reserved
      ? { kind: 'sent', message: existing ?? db.admitReservedBotRequest(mail, args.onAdmitted) }
      : db.admitBotRequest({ ...request, message: mail, onAdmitted: args.onAdmitted })
    if (admission.kind !== 'sent') {
      return blockedReceipt(admission)
    }
    const { message } = admission
    runtimeBotGroups(runtime).noteMailed(groupScope?.operationId, target.id)
    card.write({ messageId: message.id })
    const sent = recordReceiptForPostCommitNudge(
      args.recordMutationReceipt,
      { message: exposeMessage(message), next: heldChatSentNext(record, held) },
      () => runtime.notifyMessageArrived(message.to_handle, message.type)
    )
    if (existing) {
      return { sent: true, receipt: sent.receipt }
    }
    if (args.held) {
      args.held.push(sent.nudge)
    } else {
      sent.nudge()
    }
    return { sent: true, receipt: sent.receipt }
  }
  const transfer = handoff ? stageItemHandoff(runtime, handoff) : undefined
  /** `--chat new`: the request opens a chat the bot starts for it, shown in its tab bar. */
  const inNewChat = () => {
    // Held before the chat is made, so a competing send makes none.
    const reservation = db.reserveBotRequest({ ...request, messageId })
    if (reservation.kind !== 'reserved') {
      return Promise.resolve(blockedReceipt(reservation).receipt)
    }
    return admitInNewChat(runtime, target, record, args.from, params.subject, {
      admit: async (chat) => {
        const address = sessionAddress(chat.id)
        const mail = prepareAdmission(address)
        if (!transfer) {
          return admit(mail, true)
        }
        const eventId = await transfer.move(chat, { ...mail, toBotId: target.id })
        const admitted = admit(prepareAdmission(address), true)
        transfer.markSent(eventId)
        return admitted
      },
      release: () => db.releaseBotRequest(messageId),
      keepOnFailure: transfer?.keepOnFailure
    })
  }
  if (groupScope) {
    return admit(prepareAdmission(sessionAddress(groupScope.target.sessionId))).receipt
  }
  // Whoever the sending turn acts for, the request lands where it was addressed; its record says who asked.
  if (receiving.newChat) {
    return inNewChat()
  }
  // A chat whose last turn failed queues it like its owner's own follow-ups; the sender is told.
  if (receiving.via === 'address') {
    const home = receiving.chat !== null && receiving.chat === target.chatSessionId
    const held = await failureHeldChat(runtime, receiving.chat, home)
    return admit(prepareAdmission(args.to), false, held).receipt
  }
  // Held through the store, so a new Chat can't retire this one between choosing it and mailing it.
  return runtimeBotChats(runtime).withChat(target.id, async (sessionId) => {
    const held = await failureHeldChat(runtime, sessionId, true)
    return admit(prepareAdmission(sessionAddress(sessionId)), false, held).receipt
  })
}
