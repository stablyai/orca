import { heldChatSentNext, type HeldChat } from '../../../../../bots/bot-held-chat-request'
import type { BotRequestRecord } from '../../../../../bots/bot-request-view'
import type { BotRequestAdmission } from '../../../../orchestration/db/bot-requests/bot-request-store'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { handoffMailbox } from '../../../../orchestration/dock/worker-dock-delegations'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { caseActionReceipt, checkCaseChat } from './case-mail'
import { assertPeerMailNotHome } from './case-mail-home'
import { sessionAddress } from './bot-request-conversation'
import type { SendBotRequestArgs } from './bot-request-send-args'
import { exposeMessage } from './mailbox-message-receipt'
import { recordReceiptForPostCommitNudge } from './mutation-replay-nudge'
import { resolveBareOrchestrationRecipient } from './recipient-routing'

export type BlockedBotRequestReceipt = (r: Exclude<BotRequestAdmission, { kind: 'sent' }>) => {
  sent: false
  receipt: unknown
}

export function storeBotRequest(
  args: SendBotRequestArgs,
  mail: {
    from: string
    messageId: string
    record: BotRequestRecord
    request: Omit<Parameters<OrchestrationDb['admitBotRequest']>[0], 'message' | 'onAdmitted'>
    payload: string
    senderDispatchId: string | undefined
    questionLinked: boolean
  },
  check: () => void,
  blockedReceipt: BlockedBotRequestReceipt,
  onSent: (messageId: string) => void
) {
  const { runtime, db, params, receiving, acting, caseMail } = args
  const { from, messageId, record, request, payload, senderDispatchId, questionLinked } = mail
  const { purpose, toBotId } = request
  return (address: string, reserved = false, held?: HeldChat | null) => {
    if (caseMail) {
      const earlier = caseActionReceipt(db, caseMail, toBotId, purpose, params)
      if (earlier) {
        return { sent: false, receipt: earlier }
      }
      const senderBot = acting.bot
      const senderCase = senderBot && db.getCaseChat(caseMail.caseId, senderBot.id)
      if (
        !senderBot ||
        !senderCase ||
        sessionAddress(checkCaseChat(runtime, caseMail.caseId, senderBot, senderCase)) !== from
      ) {
        throw new OrchestrationError(
          'bot_case_chat_unavailable',
          'The sending case chat changed before admission. Nothing was sent.',
          { effectsApplied: false }
        )
      }
    }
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
    assertPeerMailNotHome(runtime, recipient.to, Boolean(acting.bot || args.pairedSender), db)
    check()
    const messageInput = {
      id: messageId,
      from,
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
    const onAdmitted = caseMail
      ? () => {
          db.recordCaseAction(
            caseMail.caseId,
            caseMail.fromBotId,
            toBotId,
            caseMail.actionId,
            messageId
          )
          args.onAdmitted?.()
        }
      : args.onAdmitted
    const admission: BotRequestAdmission = reserved
      ? { kind: 'sent', message: db.admitReservedBotRequest(messageInput, onAdmitted) }
      : db.admitBotRequest({ ...request, message: messageInput, onAdmitted })
    if (admission.kind !== 'sent') {
      return blockedReceipt(admission)
    }
    const { message } = admission
    onSent(message.id)
    const sent = recordReceiptForPostCommitNudge(
      args.recordMutationReceipt,
      {
        message: exposeMessage(message),
        ...(caseMail ? { caseId: caseMail.caseId } : {}),
        next: heldChatSentNext(record, held, questionLinked)
      },
      () => runtime.notifyMessageArrived(message.to_handle, message.type)
    )
    if (args.held) {
      args.held.push(sent.nudge)
    } else {
      sent.nudge()
    }
    return { sent: true, receipt: sent.receipt }
  }
}
