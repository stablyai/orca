import { OrchestrationError } from '../../orchestration-error'
import { BOT_ITEM_MAIL_SENDER } from '../../../../../shared/bots/bot-item-mail-sender'
import { isDispatchMutationMessageType } from '../../../../../shared/rpc-contract/orchestration/orchestration-params'

export const BOT_SIDE_CHAT_NOTICE_SENDER = 'orca:side-chat'

export type OrcaAuthoredMail = 'item-mail' | 'bot-request' | 'side-chat-notice'

/** Reserve Orca's own senders, bot requests, and persisted lifecycle decisions for their writers. */
export function callerMailProvenance(msg: {
  from: string
  type?: string
  payload?: string
  orcaAuthored?: OrcaAuthoredMail
}): string | undefined {
  const { from, payload, orcaAuthored } = msg
  if (orcaAuthored === 'item-mail' || orcaAuthored === 'side-chat-notice') {
    return payload
  }
  if (from === BOT_ITEM_MAIL_SENDER || from === BOT_SIDE_CHAT_NOTICE_SENDER) {
    throw new OrchestrationError('invalid_argument', `${from} is Orca's own sender.`)
  }
  const lifecycle = isDispatchMutationMessageType(msg.type)
  if (!payload || (orcaAuthored && !lifecycle)) {
    return payload
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    return payload
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return payload
  }
  if (
    (!lifecycle || !('_orcaLifecycleRejection' in parsed)) &&
    (orcaAuthored || !('botRequest' in parsed))
  ) {
    return payload
  }
  const fields = Object.fromEntries(Object.entries(parsed))
  if (!orcaAuthored) {
    delete fields.botRequest
  }
  // A refusal belongs to the database update that records the lifecycle decision.
  if (lifecycle) {
    delete fields._orcaLifecycleRejection
  }
  return JSON.stringify(fields)
}
