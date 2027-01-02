/** Stores mail to a bot with Orca's record of the request beside it, after the checks pass. */

import type {
  BotNewChatReceipt,
  OrchestrationSendResult,
  OrchestrationUnsentResult
} from '#shared/orchestration/mailbox/orchestration-send-result'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { resolveBotNewChatSetupOverride } from '../../../../../bots/settings/bot-agent-setup-validation'
import { hostOffersNewChatAgent } from '../../bots/roster/agent-choices'
import { loadGroupMember } from '../../../../../bots/groups/bot-group-runtime-registry'
import { randomUUID } from 'node:crypto'
import { runtimeBotChats } from '../../../../../bots/chats/bot-chat-session'
import {
  failureHeldChat,
  heldChatSentNext,
  type HeldChat
} from '../../../../../bots/chats/bot-held-chat-request'
import { admitInNewChat, sessionAddress } from './bot-request-conversation'
import { ownerChatCard } from './bot-request-owner-card'
import { botRequestPayload } from '../../../../../bots/requests/bot-request-view'
import type { BotRequestRecord } from '../../../../../bots/requests/bot-request-view'
import { turnsWorkIsFor } from '../../../../../bots/turns/bot-turn-for'
import { requestAskedBy, requestAskersOf } from '../../../../../bots/access/bot-request-askers-of'
import type { BotRequestAdmission } from '../../../../orchestration/db/bot-requests/bot-request-store'
import {
  BOT_REQUEST_TYPE_REFUSAL,
  botNotFound,
  botRequestRefusal,
  isBotRequestPurpose
} from '../../../../../bots/requests/bot-request-policy'
import { generateId } from '../../../../orchestration/db/generated-id'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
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
import { botChatMailReachNow } from '../../bots/chats/chat-reach'
import { resolveItem } from '../../bots/items/write-support'
import { recordReceiptForPostCommitNudge } from './mutation-replay-nudge'
import { botRequestChain, botRequestSendKey } from './bot-request-chain'
import { answersRequest, askedInConversation, botRequestSender } from './bot-request-record'
import { resolveBareOrchestrationRecipient } from './recipient-routing'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { handoffMailbox } from '../../../../orchestration/dock/worker-dock-delegations'
import { statusNoteInstead } from './bot-status-note'
import { assertOwnGroupSeat, groupRequestChat } from './bot-group-request-chat'
import type { SendBotRequestArgs, SendParamsInput } from './bot-request-send-args'

export type BotSendReceipt = OrchestrationSendResult | OrchestrationUnsentResult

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
): Promise<{ receipt: BotSendReceipt; nudge: () => void } | null> {
  const { runtime } = context
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const reach = botAddressReach(runtime, db, mail.to, mail.sender)
  const found = await receivingBot(runtime, reach, mail.to)
  if (!found) {
    return null
  }
  const { id, name } = found.bot
  if (runtime.parts.bots.records.departures.leaving().has(id)) {
    throw new OrchestrationError(
      'runtime_unavailable',
      `${name} is moving to another computer. Nothing was sent. Send it again in a minute.`
    )
  }
  const receiving = mail.newChat ? { ...found, newChat: true } : found
  const callerSessionId = sessionCallerOf(context.orchestrationCaller)?.sessionId
  await loadGroupMember(runtime, receiving.chat)
  if (mail.to.includes('bot-group-member-')) {
    assertOwnGroupSeat(runtime, callerSessionId, receiving)
  }
  const acting = await readActingSender(runtime, db, callerSessionId, mail, receiving)
  if (!acting) {
    return null
  }
  const note = await statusNoteInstead(context, mail, acting, receiving)
  if (note) {
    return note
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
    ...(mail.holdNudge ? { held } : {})
  })
  return { receipt, nudge: () => held.splice(0).forEach((nudge) => nudge()) }
}

/** Every refusal, from the first check to a blocked admission, leaves the owner's card. */
async function sendBotRequest(args: SendBotRequestArgs): Promise<BotSendReceipt> {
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
): Promise<BotSendReceipt> {
  const { runtime, db, params, receiving, acting, teammate } = args
  const chain = botRequestChain(db, acting.sessionId, acting.turn)
  const inGroup = isBotGroupMemberSession(acting.sessionId)
  /** Checked now and again just before storing, after every wait, against the bot as it is then. */
  const check = (landsInOtherChat: boolean) => {
    assertOwnGroupSeat(runtime, acting.worker ? null : acting.sessionId, receiving)
    const bot = runtime.parts.bots.records.list().find((entry) => entry.id === receiving.bot.id)
    const refusal = bot
      ? botRequestRefusal({
          enabled: runtime.parts.bots.records.enabled(),
          target: bot,
          senderBotId: acting.bot?.id ?? null,
          toOtherChat: landsInOtherChat,
          type: params.type,
          fromWorker: acting.worker !== undefined,
          inGroup
        })
      : botNotFound(receiving.bot.name, runtime.parts.bots.records.list())
    if (refusal || !bot || !isBotRequestPurpose(params.type)) {
      return refuse(refusal ?? BOT_REQUEST_TYPE_REFUSAL)
    }
    return { bot, purpose: params.type }
  }
  const namesOtherChat = toOtherChat(receiving, acting.sessionId)
  const { bot: target, purpose } = check(namesOtherChat)
  // Lets the asking worker's turn stop wait for the bot's answer.
  const senderDispatchId =
    purpose === 'question' && !args.pairedSender && !args.pairedDevice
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
  const item = params.item
    ? await resolveItem(runtime.parts.bots.botItems.store(), params.item)
    : null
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
    ...botRequestSender(acting, args),
    ...(acting.worker ? { fromWorker: true } : {}),
    toBotId: target.id,
    toBotName: target.name,
    purpose,
    depth: chain.depth,
    askers: requestAskersOf(acting.turn),
    askedBy: requestAskedBy(acting.turn),
    isFor: turnsWorkIsFor(acting.turn),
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
    ...(sendTurn
      ? { sendKey: botRequestSendKey(sendTurn, target, landsIn, purpose, params, item?.uid) }
      : {}),
    toBotId: target.id,
    purpose
  }
  const blockedReceipt = (
    blocked: Exclude<BotRequestAdmission, { kind: 'sent' }>
  ): { sent: false; receipt: BotSendReceipt } => {
    const earlier = db.inbox.getMessageById(blocked.messageId)
    return {
      sent: false,
      receipt: {
        ...(earlier ? { message: exposeMessage(earlier) } : {}),
        duplicate: true,
        next: earlier
          ? `${target.name} already has this request, so no second message was sent.`
          : `Orca cannot confirm that ${target.name} received the first request. Check that send's own result and your mail for a reply before deciding whether to ask again.`
      }
    }
  }
  const messageId = args.messageId ?? generateId('msg')
  // Checked before a conversation is made for it; the store checks again as it stores.
  const blocked = db.botRequests.botRequestBlocked(key)
  if (blocked) {
    return blockedReceipt(blocked).receipt
  }
  const questionLinked =
    record.fromBotId !== null &&
    record.fromBotId === record.toBotId &&
    record.purpose === 'handoff' &&
    record.answersRequest !== undefined &&
    db.botRequests.getBotRequest(record.answersRequest)?.purpose === 'question'
  const payload = botRequestPayload(
    record,
    messageId,
    args.from,
    args.images,
    questionLinked,
    params.payload
  )
  const request = {
    ...key,
    fromBotId: record.fromBotId,
    depth: record.depth,
    record: JSON.stringify(record)
  }
  /** `reserved`: the request's place is already held, so only its mail is stored. */
  /** `held`: the chat a failed turn holds that this request queues in, named to the sender. */
  const admit = (
    address: string,
    reserved = false,
    held?: HeldChat | null,
    newChat?: BotNewChatReceipt
  ) => {
    const recipient =
      address.startsWith('run:') && receiving.via === 'address'
        ? { ok: true as const, to: address, runId: address.slice('run:'.length) }
        : resolveBareOrchestrationRecipient({
            runtime,
            db,
            handle: address,
            senderRunId: args.senderRunId,
            senderCoordinates: (id) => db.runs.getCoordinatedRun(args.sender, id) !== undefined
          })
    if (!recipient.ok) {
      throw new OrchestrationError(recipient.code, recipient.message)
    }
    // The bot may have been paused or removed while the Chat was found.
    check(landsInOtherChat)
    room?.groups.assertPeerScope(groupScope)
    const mail = {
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
      senderDispatchId,
      senderPaneKey: args.senderPaneKey,
      answerSenderSnapshot: args.senderSnapshot
    }
    const admission: BotRequestAdmission = reserved
      ? { kind: 'sent', message: db.botRequests.admitReservedBotRequest(mail, args.onAdmitted) }
      : db.botRequests.admitBotRequest({ ...request, message: mail, onAdmitted: args.onAdmitted })
    if (admission.kind !== 'sent') {
      return blockedReceipt(admission)
    }
    const { message } = admission
    room?.groups.noteMailed(groupScope, target.id, message.id)
    card.write({ messageId: message.id })
    const sent = recordReceiptForPostCommitNudge(
      args.recordMutationReceipt,
      {
        message: exposeMessage(message),
        ...(newChat ? { newChat } : {}),
        next: heldChatSentNext(record, held, questionLinked)
      },
      () => runtime.parts.mail.notifyMessageArrived(message.to_handle, message.type)
    )
    if (args.held) {
      args.held.push(sent.nudge)
    } else {
      sent.nudge()
    }
    return { sent: true, receipt: sent.receipt }
  }
  /** `--chat new`: the request opens a chat the bot starts for it, shown in its tab bar. */
  const inNewChat = async () => {
    const hasOverride =
      params.agent !== undefined || params.model !== undefined || params.effort !== undefined
    const setupOverride = hasOverride
      ? await resolveBotNewChatSetupOverride(runtime, target, {
          agent: params.agent,
          model: params.model,
          effort: params.effort
        })
      : undefined
    if (
      teammate &&
      setupOverride &&
      setupOverride.agent !== target.agent &&
      !(await hostOffersNewChatAgent(runtime, setupOverride.agent))
    ) {
      throw new OrchestrationError(
        'invalid_argument',
        `Bot agent "${setupOverride.agent}" is not offered for new chats on this host.`
      )
    }
    // Held before the chat is made, so a competing send makes none.
    const reservation = db.botRequests.reserveBotRequest({ ...request, messageId })
    if (reservation.kind !== 'reserved') {
      return blockedReceipt(reservation).receipt
    }
    return admitInNewChat(runtime, target, record, args.from, params.subject, teammate, {
      admit: (address, newChat) => admit(address, true, undefined, newChat),
      release: () => db.botRequests.releaseBotRequest(messageId),
      setupOverride
    })
  }
  if (groupScope) {
    const { sessionId } = groupScope.target
    const { sent, receipt } = admit(sessionAddress(sessionId))
    // Read only after the receiver is woken, so never for a caller that wakes it later; an unreadable
    // chat keeps the text above.
    const held = sent && !args.held ? await failureHeldChat(runtime, sessionId, false) : null
    return held && typeof receipt === 'object'
      ? { ...receipt, next: heldChatSentNext(record, held, questionLinked) }
      : receipt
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
      receiving.chat !== null &&
      botChatMailReachNow(runtime, target, receiving.chat).kind === 'closed'
    if (!closedToHome) {
      return admit(args.to, false, held).receipt
    }
  }
  // Held through the store, so a new Chat can't retire it before mailing; a teammate's goes to their Home.
  return runtimeBotChats(runtime).withChat(target.id, teammate ?? 'owner', async (sessionId) => {
    const held = await failureHeldChat(runtime, sessionId, true, !teammate)
    return admit(sessionAddress(sessionId), false, held).receipt
  })
}
