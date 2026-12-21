// Admission checks, record assembly, and duplicate receipts for bot request sends.
import type { Bot } from '../../../../../../shared/bot-types'
import type { GroupPeerScope } from '../../../../../bots/bot-group-peer-requests'
import { requestAskersOf } from '../../../../../bots/bot-request-askers-of'
import {
  BOT_REQUEST_TYPE_REFUSAL,
  botNotFound,
  botRequestRefusal,
  isBotRequestPurpose,
  type BotRequestPurpose
} from '../../../../../bots/bot-request-policy'
import type { BotRequestRecord } from '../../../../../bots/bot-request-view'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { BotRequestAdmission } from '../../../../orchestration/db/bot-requests/bot-request-store'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { refuse, type ActingSender, type ReceivingBot } from './bot-recipient'
import type { BotRequestChain } from './bot-request-chain'
import { answersRequest, botRequestSender } from './bot-request-record'
import type { SendBotRequestArgs } from './bot-request-send-args'
import { exposeMessage } from './mailbox-message-receipt'
import { resolveBareOrchestrationRecipient } from './recipient-routing'

export function buildBotRequestRecord(input: {
  db: OrchestrationDb
  acting: ActingSender
  sender: Pick<SendBotRequestArgs, 'from' | 'pairedSender' | 'pairedDevice'>
  target: Pick<Bot, 'id' | 'name'>
  purpose: BotRequestPurpose
  chain: Pick<BotRequestChain, 'depth'>
  groupScope: GroupPeerScope | null
  itemUid: string | null
  asked: Pick<BotRequestRecord, 'askedInConversation'>
}): BotRequestRecord {
  const { db, acting, sender, target, purpose, chain, groupScope, itemUid, asked } = input
  return {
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
    ...(itemUid ? { item: itemUid } : {}),
    ...botRequestSender(acting, sender),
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
}

export function assertBotRequestAllowed(input: {
  runtime: OrcaRuntimeService
  receiving: ReceivingBot
  acting: ActingSender
  type: string | undefined
  inGroup: boolean
  landsInOtherChat: boolean
}): { bot: Bot; purpose: BotRequestPurpose } {
  const { runtime, receiving, acting, type, inGroup, landsInOtherChat } = input
  const bot = runtime.bots.list().find((entry) => entry.id === receiving.bot.id)
  const refusal = bot
    ? botRequestRefusal({
        enabled: runtime.bots.enabled(),
        target: bot,
        senderBotId: acting.bot?.id ?? null,
        toOtherChat: landsInOtherChat,
        type,
        fromWorker: acting.worker !== undefined,
        inGroup
      })
    : botNotFound(receiving.bot.name, runtime.bots.list())
  if (refusal || !bot || !isBotRequestPurpose(type)) {
    return refuse(refusal ?? BOT_REQUEST_TYPE_REFUSAL)
  }
  return { bot, purpose: type }
}

export function blockedBotRequestReceipt(
  db: OrchestrationDb,
  targetName: string,
  blocked: Exclude<BotRequestAdmission, { kind: 'sent' }>
): { sent: false; receipt: unknown } {
  const earlier = db.getMessageById(blocked.messageId)
  return {
    sent: false,
    receipt: {
      ...(earlier ? { message: exposeMessage(earlier) } : {}),
      duplicate: true,
      next: `${targetName} already has this request, so no second message was sent.`
    }
  }
}

export function isQuestionLinkedHandoff(db: OrchestrationDb, record: BotRequestRecord): boolean {
  return (
    record.fromBotId !== null &&
    record.fromBotId === record.toBotId &&
    record.purpose === 'handoff' &&
    record.answersRequest !== undefined &&
    db.getBotRequest(record.answersRequest)?.purpose === 'question'
  )
}

export function resolveBotRequestRecipient(
  args: Pick<SendBotRequestArgs, 'runtime' | 'db' | 'receiving' | 'senderRunId' | 'sender'>,
  address: string
): { to: string; runId: string | undefined } {
  const { runtime, db, receiving, senderRunId, sender } = args
  if (address.startsWith('run:') && receiving.via === 'address') {
    return { to: address, runId: address.slice('run:'.length) }
  }
  const recipient = resolveBareOrchestrationRecipient({
    runtime,
    db,
    handle: address,
    senderRunId,
    senderCoordinates: (runId) => db.getCoordinatedRun(sender, runId) !== undefined
  })
  if (!recipient.ok) {
    throw new OrchestrationError(recipient.code, recipient.message)
  }
  return recipient
}
