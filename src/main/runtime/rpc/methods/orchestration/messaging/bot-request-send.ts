/** Stores mail to a bot with Orca's record of the request beside it, after the checks pass. */

import { isBotGroupMemberSession } from '../../../../../../shared/bots/bot-group'
import { loadGroupMember } from '../../../../../bots/bot-group-runtime-registry'
import { randomUUID } from 'node:crypto'
import { runtimeBotChats } from '../../../../../bots/bot-chat-session'
import { failureHeldChat } from '../../../../../bots/bot-held-chat-request'
import { admitInNewChat, sessionAddress } from './bot-request-conversation'
import { ownerChatCard } from './bot-request-owner-card'
import type { BotRequestRecord } from '../../../../../bots/bot-request-view'
import { requestAskersOf } from '../../../../../bots/bot-request-askers-of'
import type { BotRequestAdmission } from '../../../../orchestration/db/bot-requests/bot-request-store'
import {
  BOT_REQUEST_TYPE_REFUSAL,
  botNotFound,
  botRequestRefusal,
  isBotRequestPurpose
} from '../../../../../bots/bot-request-policy'
import { generateId } from '../../../../orchestration/db/generated-id'
import type { RunRow } from '../../../../orchestration/db/orchestration-records'
import type { RpcContext } from '../../../core'
import {
  botAddressReach,
  readActingSender,
  receivingBot,
  refuse,
  toOtherChat,
  type ActingMail
} from './bot-recipient'
import { exposeMessage } from './mailbox-message-receipt'
import { botChatMailReachNow } from '../../bots-chats'
import { resolveItem } from '../../bots-items-write-support'
import { botRequestChain, botRequestSendKey } from './bot-request-chain'
import {
  answersRequest,
  askedInConversation,
  botRequestPayload,
  botRequestSender
} from './bot-request-record'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { statusNoteInstead } from './bot-status-note'
import { groupRequestChat } from './bot-group-request-chat'
import type { SendBotRequestArgs, SendParamsInput } from './bot-request-send-args'
import { caseActionReceipt, caseChat, caseMailOf, checkCaseChat } from './case-mail'
import { storeBotRequest } from './bot-request-admission'
import { assertPeerMailNotHome } from './case-mail-home'

/** Mail that reaches a bot, by any address, is held to who the sending turn is for; null for other mail. */
export async function sendToBot(
  context: RpcContext,
  mail: ActingMail & {
    params: SendParamsInput
    from: string
    to: string
    routing: { run: RunRow | undefined }
    /** `--chat new`: the request opens a new chat on the receiving bot. */
    newChat?: boolean
    /** Chosen by the sender (an item made for another bot), so it can find the mail it sent. */
    messageId?: string
    /** The recipient isn't woken until the caller runs `nudge`: an item it names is made first. */
    holdNudge?: boolean
  } & Pick<
      SendBotRequestArgs,
      'senderSnapshot' | 'pairedSender' | 'images' | 'onAdmitted' | 'chatPicked' | 'homeOnceClosed'
    >
): Promise<{ receipt: unknown; nudge: () => void } | null> {
  const { runtime } = context
  const db = runtime.getOrchestrationDb()
  const reach = botAddressReach(runtime, db, mail.to, mail.sender)
  const found = await receivingBot(runtime, reach, mail.to)
  if (!found) {
    return null
  }
  const receiving = mail.newChat ? { ...found, newChat: true } : found
  const callerSessionId = sessionCallerOf(context.orchestrationCaller)?.sessionId
  if (mail.to.includes('bot-group-member-') && !isBotGroupMemberSession(callerSessionId)) {
    throw new Error(
      'Group bot sessions accept peer requests only from current members of their own group.'
    )
  }
  const acting = await readActingSender(runtime, db, callerSessionId, mail, receiving)
  if (!acting) {
    return null
  }
  const note = await statusNoteInstead(context, mail, acting, receiving)
  if (note) {
    return note
  }
  const caseMail = await caseMailOf(
    runtime,
    acting,
    mail.params,
    mail.to,
    receiving.bot,
    Boolean(mail.newChat || mail.chatPicked || mail.pairedSender || mail.teammate)
  )
  if (!caseMail && !mail.newChat && receiving.via === 'alias') {
    assertPeerMailNotHome(runtime, mail.to, Boolean(acting.bot || mail.pairedSender), db)
  }
  const held: (() => void)[] = []
  const receipt = await sendBotRequest({
    runtime,
    db,
    ...mail,
    receiving,
    acting,
    senderRunId: mail.routing.run?.id,
    senderPaneKey: mail.sender.paneKey ?? undefined,
    recordMutationReceipt: context.recordMutationReceipt,
    ...(caseMail ? { caseMail } : {}),
    ...(mail.holdNudge ? { held } : {})
  })
  return { receipt, nudge: () => held.splice(0).forEach((nudge) => nudge()) }
}

/** Every refusal, from the first check to a blocked admission, leaves the owner's card. */
async function sendBotRequest(args: SendBotRequestArgs): Promise<unknown> {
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
  const { runtime, db, params, receiving, acting, teammate, caseMail } = args
  const chain = botRequestChain(db, acting.sessionId, acting.turn)
  const inGroup = isBotGroupMemberSession(acting.sessionId)
  /** Checked now and again just before storing, after every wait, against the bot as it is then. */
  const check = (landsInOtherChat: boolean) => {
    const bot = runtime.bots.list().find((entry) => entry.id === receiving.bot.id)
    const refusal = bot
      ? botRequestRefusal({
          enabled: runtime.bots.enabled(),
          target: bot,
          senderBotId: acting.bot?.id ?? null,
          toOtherChat: landsInOtherChat,
          type: params.type,
          fromWorker: acting.worker !== undefined,
          inGroup
        })
      : botNotFound(receiving.bot.name, runtime.bots.list())
    if (refusal || !bot || !isBotRequestPurpose(params.type)) {
      return refuse(refusal ?? BOT_REQUEST_TYPE_REFUSAL)
    }
    return { bot, purpose: params.type }
  }
  const namesOtherChat = toOtherChat(receiving, acting.sessionId)
  const { bot: target, purpose } = check(namesOtherChat)
  const prior = caseMail && caseActionReceipt(db, caseMail, target.id, purpose, params)
  if (prior) {
    return prior
  }
  // Lets the asking worker's turn stop wait for the bot's answer.
  const senderDispatchId =
    purpose === 'question' && !caseMail && !args.pairedSender && !args.pairedDevice
      ? acting.dispatchId
      : undefined
  const room = await loadGroupMember(runtime, acting.sessionId)
  const groupScope = room && (await room.groups.peerScope(room.sessionId, target.id, acting.turn))
  const landsIn = groupRequestChat(groupScope, args, target.name)
  // In a group the request lands in the target's chat in the room: the sending chat when it names itself.
  const landsInOtherChat = groupScope ? landsIn !== acting.sessionId : namesOtherChat
  if (groupScope) {
    check(landsInOtherChat)
  }
  // Kept by uid: an item's number reads as a different item on a paired computer.
  const item = params.item ? await resolveItem(runtime.botItems.store(), params.item) : null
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
    ...(caseMail ? { caseId: caseMail.caseId } : {}),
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
    // A send is keyed by the chat it lands in: only this same send to that chat again is a duplicate;
    // a new request to a bot the chain reached is delivered.
    ...(sendTurn && !caseMail
      ? { sendKey: botRequestSendKey(sendTurn, target, landsIn, purpose, params) }
      : {}),
    toBotId: target.id,
    purpose
  }
  const blockedReceipt = (
    blocked: Exclude<BotRequestAdmission, { kind: 'sent' }>
  ): { sent: false; receipt: unknown } => {
    const earlier = db.getMessageById(blocked.messageId)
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
  const questionLinked =
    record.fromBotId !== null &&
    record.fromBotId === record.toBotId &&
    record.purpose === 'handoff' &&
    record.answersRequest !== undefined &&
    db.getBotRequest(record.answersRequest)?.purpose === 'question'
  const caseFrom =
    caseMail && acting.bot
      ? sessionAddress(
          await caseChat(runtime, caseMail.caseId, acting.bot, `Case ${caseMail.caseId}`)
        )
      : args.from
  const payload = botRequestPayload(record, messageId, caseFrom, args.images, questionLinked)
  const request = {
    ...key,
    fromBotId: record.fromBotId,
    depth: record.depth,
    record: JSON.stringify(record)
  }
  const admit = storeBotRequest(
    args,
    { from: caseFrom, messageId, record, request, payload, senderDispatchId, questionLinked },
    () => {
      check(landsInOtherChat)
      room?.groups.assertPeerScope(groupScope)
    },
    blockedReceipt,
    (id) => {
      room?.groups.noteMailed(groupScope?.operationId, target.id)
      card.write({ messageId: id })
    }
  )
  /** `--chat new`: the request opens a chat the bot starts for it, shown in its tab bar. */
  const inNewChat = () => {
    // Held before the chat is made, so a competing send makes none.
    const reservation = db.reserveBotRequest({ ...request, messageId })
    if (reservation.kind !== 'reserved') {
      return Promise.resolve(blockedReceipt(reservation).receipt)
    }
    return admitInNewChat(runtime, target, record, args.from, params.subject, teammate, {
      admit: (address) => admit(address, true),
      release: () => db.releaseBotRequest(messageId)
    })
  }
  if (caseMail) {
    const sessionId = await caseChat(runtime, caseMail.caseId, target, params.subject)
    const held = await failureHeldChat(runtime, sessionId, false)
    const boundId = db.getCaseChat(caseMail.caseId, target.id) ?? sessionId
    return admit(
      sessionAddress(checkCaseChat(runtime, caseMail.caseId, target, boundId)),
      false,
      held
    ).receipt
  }
  if (groupScope) {
    return admit(sessionAddress(groupScope.target.sessionId)).receipt
  }
  // Whoever the sending turn acts for, the request lands where it was addressed; its record says who asked.
  if (receiving.newChat) {
    return inNewChat()
  }
  // A chat whose last turn failed queues it like its owner's own follow-ups; the sender is told.
  if (receiving.via === 'address') {
    const home = receiving.chat !== null && receiving.chat === target.chatSessionId
    const held = await failureHeldChat(runtime, receiving.chat, home)
    const closedToHome =
      args.homeOnceClosed === true &&
      !(db.isCaseMailStrict() && (acting.bot || args.pairedSender)) &&
      receiving.chat !== null &&
      botChatMailReachNow(runtime, target, receiving.chat).kind === 'closed'
    if (!closedToHome) {
      return admit(args.to, false, held).receipt
    }
  }
  // Held through the store, so a new Chat can't retire it before mailing; a teammate's goes to their Home.
  return runtimeBotChats(runtime).withChat(target.id, teammate ?? 'owner', async (sessionId) => {
    const held = await failureHeldChat(runtime, sessionId, true)
    return admit(sessionAddress(sessionId), false, held).receipt
  })
}
